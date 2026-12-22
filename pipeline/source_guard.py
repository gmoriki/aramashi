"""収集元の URL、応答サイズ、解析時間、日付を検査する。"""

import gzip
import http.client
import io
import re
import signal
import threading
import time
import urllib.parse
import urllib.request
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone

MAX_HTML_BYTES = 20 * 1024 * 1024
MAX_PDF_BYTES = 100 * 1024 * 1024


def official_url(url) -> str:
    if not isinstance(url, str):
        return ""
    url = url.strip()
    if re.search(r"[\s\x00-\x1f\x7f-\x9f]", url):
        return ""
    # urllib はホストの % エスケープを復号するため、ホストには DNS 名だけを許す。
    match = re.match(
        r"(https?)://((?:[a-z0-9-]+\.)+go\.jp)(?::([0-9]+))?(?=[/?#]|$)",
        url, re.I | re.ASCII,
    )
    if not match:
        return ""
    scheme, host, port = match.groups()
    if scheme.lower() == "http":
        return "https://" + host + url[match.end():] if port in (None, "80") else ""
    return url if port in (None, "443") else ""


def join_url(base, href) -> str:
    """相対リンクを絶対URLにする。壊れたリンクは後の検査で必ず落ちる値にし、1件の不正でページ全体を失わない。"""
    try:
        return urllib.parse.urljoin(base, href)
    except ValueError:
        return "about:invalid"


class OfficialRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if official_url(req.full_url):
            newurl = official_url(newurl)
            if not newurl:
                raise ValueError("unofficial redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


urllib.request.install_opener(urllib.request.build_opener(OfficialRedirectHandler()))


def open_official(url, headers=None, timeout=25):
    url = official_url(url)
    if not url:
        raise ValueError("unofficial URL")
    req = urllib.request.Request(url, headers=headers or {})
    return urllib.request.urlopen(req, timeout=timeout)


def read_limited(resp, max_bytes, max_seconds=180) -> bytes:
    deadline = time.monotonic() + max_seconds
    data = bytearray()
    declared = getattr(resp, "length", None)
    # read(n) は n バイト揃うまで戻らず、時間を判定できない。届いた分だけ返す read1 を使う。
    read = getattr(resp, "read1", None) or resp.read
    while True:
        chunk = read(min(65536, max_bytes + 1 - len(data)))
        if time.monotonic() > deadline:
            raise TimeoutError("response timed out")
        if not chunk:
            # サイズを指定した読み取りは、途中で切れた応答を例外にしない。宣言された長さと比べる。
            if isinstance(declared, int) and declared > len(data):
                raise http.client.IncompleteRead(bytes(data), declared - len(data))
            return bytes(data)
        if len(data) + len(chunk) > max_bytes:
            raise ValueError("response too large")
        data.extend(chunk)


def gunzip_limited(raw, max_bytes):
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        return read_limited(stream, max_bytes)


def read_response(resp, max_bytes=MAX_HTML_BYTES):
    raw = read_limited(resp, max_bytes)
    if (resp.headers.get("Content-Encoding") or "").lower() == "gzip" or raw.startswith(b"\x1f\x8b"):
        return gunzip_limited(raw, max_bytes)
    return raw


@contextmanager
def time_limit(seconds):
    if not hasattr(signal, "SIGALRM") or threading.current_thread() is not threading.main_thread():
        yield
        return

    def expired(*_):
        raise TimeoutError("parsing timed out")

    handler = signal.signal(signal.SIGALRM, expired)
    timer = signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, handler)
        signal.setitimer(signal.ITIMER_REAL, *timer)


def valid_iso_date(y, m, d, today=None) -> str | None:
    try:
        day = date(y, m, d)
    except (ValueError, TypeError, OverflowError):
        return None
    today = today or datetime.now(timezone(timedelta(hours=9))).date()
    return day.isoformat() if (day - today).days <= 400 else None


def checked_iso_date(value) -> str | None:
    """「YYYY-MM-DD」の文字列を検査する。形が違う値や valid_iso_date が拒む日付は None。"""
    match = re.fullmatch(r"([0-9]{4})-([0-9]{2})-([0-9]{2})", value) if isinstance(value, str) else None
    return valid_iso_date(*map(int, match.groups())) if match else None


def bounded_int(value, digits=4) -> int | None:
    """外部の数字を、桁数の上限つきで整数にする。長すぎる数字や数字以外は None。"""
    text = str(value).strip()
    return int(text) if re.fullmatch(r"\d{1,%d}" % digits, text) else None


def session_number(text) -> int | None:
    """「第N回」の N。無い時も、桁が多すぎて回次と見なせない時も None。"""
    match = re.search(r"第\s*(\d+)\s*回", text)
    return bounded_int(match.group(1)) if match else None


def sanitize_meeting_urls(meeting) -> list[str]:
    dropped = []
    for field in ("materialsUrl", "minutesUrl", "noticeUrl", "sourceIndexUrl"):
        if field not in meeting:
            continue
        original = meeting[field]
        meeting[field] = official_url(original) or None
        if original not in (None, "") and not meeting[field]:
            dropped.append(field)
    if meeting.get("documents") is not None:
        kept = []
        for doc in meeting["documents"]:
            url = official_url(doc.get("url")) if isinstance(doc, dict) else ""
            if url:
                kept.append({**doc, "url": url})
            elif "documents" not in dropped:
                dropped.append("documents")
        meeting["documents"] = kept
    return dropped


def lost_link(dropped, previous) -> bool:
    """前回はあったリンクが、今回は不正で落ちたか。その会議は取得失敗と同じく前回の記録を残す。"""
    return bool(previous) and any(previous.get(field) for field in dropped if field != "documents")


def sanitize_meetings(meetings, previous_by_id) -> tuple[list[dict], int]:
    """全会議の URL を検査し、（保存する会議, 落としたリンクの数）を返す。"""
    rows, refused = [], 0
    for meeting in meetings:
        dropped = sanitize_meeting_urls(meeting)
        refused += len(dropped)
        previous = previous_by_id.get(meeting.get("id"))
        if lost_link(dropped, previous):
            meeting = dict(previous)
            sanitize_meeting_urls(meeting)
        rows.append(meeting)
    return rows, refused
