#!/usr/bin/env python3
"""
文部科学省の審議会公開HTML（開催状況一覧 giji_list）から、過去回次を含めた
全会議のメタデータ・公式議題・配付資料PDFリンク・公式議事録リンクを収集する。

注意:
- 文科省のRSS利用規約（再配布・サイト作成禁止）を遵守し、RSSは使用せず公開HTMLのみを参照する。
- 原本PDFは再配布せず、公式URLを保持する。
- 要約生成のための一時抽出テキスト・議事録抜粋は非公開キャッシュ（data/raw/source_excerpts.json）へ分離し、
  公開リポジトリ上の data/raw/meetings_raw.json には非可逆ダイジェスト（sourceTextDigest）とメタデータのみを保存する。
"""

from __future__ import annotations

import hashlib
import html as html_lib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

import source_guard as sg

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
RAW_DIR = ROOT / "data" / "raw"
PDF_CACHE_DIR = RAW_DIR / "pdfs"
OUTPUT_PATH = RAW_DIR / "meetings_raw.json"
EXCERPTS_PATH = RAW_DIR / "source_excerpts.json"
REPORT_PATH = RAW_DIR / "collect_report.json"

USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"
REQUEST_INTERVAL_SEC = float(os.environ.get("COLLECT_REQUEST_INTERVAL_SEC", "0.7"))
JST = timezone(timedelta(hours=9))
_LAST_REQUEST_MONOTONIC: float | None = None


def pace_request() -> None:
    """直前のHTTPリクエストから最低 REQUEST_INTERVAL_SEC 秒の間隔を保証する。"""
    global _LAST_REQUEST_MONOTONIC
    now = time.monotonic()
    if _LAST_REQUEST_MONOTONIC is not None and REQUEST_INTERVAL_SEC > 0:
        elapsed = now - _LAST_REQUEST_MONOTONIC
        if elapsed < REQUEST_INTERVAL_SEC:
            time.sleep(REQUEST_INTERVAL_SEC - elapsed)
    _LAST_REQUEST_MONOTONIC = time.monotonic()


def normalize_text(text: str) -> str:
    # PDF の抽出文には UTF-8 にできない文字（孤立サロゲート）が入り得る。保存できる形にしておく。
    text = html_lib.unescape(text).encode("utf-8", "replace").decode("utf-8")
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"[ \t\u3000]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _mark_request_done() -> None:
    global _LAST_REQUEST_MONOTONIC
    _LAST_REQUEST_MONOTONIC = time.monotonic()


def fetch_bytes(url: str, timeout: int = 25) -> bytes:
    pace_request()
    headers = {"User-Agent": USER_AGENT}
    try:
        with sg.open_official(url, headers, timeout=timeout) as resp:
            return sg.read_response(resp)
    finally:
        _mark_request_done()


def fetch_bytes_conditional(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
    timeout: int = 30,
) -> tuple[bytes | None, dict[str, str], bool]:
    """条件付きGETでバイナリを取得する。304 Not Modified の場合は (None, meta, True) を返す。"""
    pace_request()
    headers = {"User-Agent": USER_AGENT}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    try:
        with sg.open_official(url, headers, timeout=timeout) as resp:
            raw = sg.read_response(resp, sg.MAX_PDF_BYTES)
            meta = {
                "etag": resp.headers.get("ETag") or etag or "",
                "lastModified": resp.headers.get("Last-Modified") or last_modified or "",
                "sha256": hashlib.sha256(raw).hexdigest()[:16],
            }
            return raw, meta, False
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return None, {"etag": etag or "", "lastModified": last_modified or ""}, True
        raise
    finally:
        _mark_request_done()


def fetch_html_conditional(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
    timeout: int = 25,
) -> tuple[str | None, dict[str, str], bool]:
    """条件付きGETでHTMLを取得する。304 Not Modified の場合は (None, meta, True) を返す。"""
    pace_request()
    headers = {"User-Agent": USER_AGENT}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    try:
        with sg.open_official(url, headers, timeout=timeout) as resp:
            raw = sg.read_response(resp)
            meta = {
                "etag": resp.headers.get("ETag") or etag or "",
                "lastModified": resp.headers.get("Last-Modified") or last_modified or "",
            }
            for enc in ("utf-8", "cp932", "euc-jp"):
                try:
                    return raw.decode(enc), meta, False
                except UnicodeDecodeError:
                    continue
            return raw.decode("utf-8", errors="replace"), meta, False
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return None, {"etag": etag or "", "lastModified": last_modified or ""}, True
        raise
    finally:
        _mark_request_done()


def resolve_minutes_detected_at(prev: dict | None, has_minutes_url: bool, now_iso: str) -> str | None:
    """議事録公開検知日時を返す（既知の検知日時を保持し、未公開→公開遷移時のみ新規記録する）。"""
    if not has_minutes_url:
        return None
    if prev is not None and prev.get("minutesDetectedAt"):
        return prev.get("minutesDetectedAt")
    if prev is not None and prev.get("minutesStatus") != "published":
        return now_iso
    return None


def build_source_text_digest(entry: dict, fallback_digest: dict | None = None) -> dict:
    """抽出本文・議事録抜粋から公開安全な非可逆ダイジェストのみを構築する。"""
    pdf_http_meta = (entry.get("httpMeta") or {}).get("pdfs") or {}
    fb = fallback_digest if isinstance(fallback_digest, dict) else {}

    if "_mergedExtractedDigests" in entry:
        extracted_digests = [
            {
                "url": d.get("url", ""),
                "excerptHash": d.get("excerptHash", ""),
                "pdfSha256": (pdf_http_meta.get(d.get("url", "")) or {}).get("sha256", d.get("pdfSha256", "")),
            }
            for d in entry.get("_mergedExtractedDigests") or []
            if isinstance(d, dict)
        ]
        has_extracted = bool(extracted_digests)
    elif "extractedDocuments" in entry:
        extracted_digests = [
            {
                "url": d.get("url", ""),
                "excerptHash": hashlib.sha256((d.get("excerpt") or "").encode("utf-8")).hexdigest()[:16],
                "pdfSha256": (pdf_http_meta.get(d.get("url", "")) or {}).get("sha256", ""),
            }
            for d in entry.get("extractedDocuments") or []
        ]
        has_extracted = bool(extracted_digests)
    else:
        extracted_digests = [
            {
                "url": d.get("url", ""),
                "excerptHash": d.get("excerptHash", ""),
                "pdfSha256": (pdf_http_meta.get(d.get("url", "")) or {}).get("sha256", d.get("pdfSha256", "")),
            }
            for d in (fb.get("extractedDocuments") or [])
            if isinstance(d, dict)
        ]
        has_extracted = bool(fb.get("hasExtractedDocuments")) or bool(extracted_digests)

    if "minutesExcerpt" in entry:
        raw_min = entry.get("minutesExcerpt") or ""
        minutes_excerpt_hash = hashlib.sha256(raw_min.encode("utf-8")).hexdigest()[:16]
        has_minutes = bool(raw_min.strip())
    elif isinstance(fb.get("minutesExcerptHash"), str) and fb.get("minutesExcerptHash"):
        minutes_excerpt_hash = fb["minutesExcerptHash"]
        has_minutes = bool(fb.get("hasMinutesExcerpt"))
    else:
        minutes_excerpt_hash = hashlib.sha256(b"").hexdigest()[:16]
        has_minutes = False

    return {
        "extractedDocuments": extracted_digests,
        "minutesExcerptHash": minutes_excerpt_hash,
        "hasExtractedDocuments": has_extracted,
        "hasMinutesExcerpt": has_minutes,
    }


def strip_source_excerpts(entry: dict, fallback_digest: dict | None = None) -> tuple[dict, dict | None]:
    """公開用レコードから生テキストを除去して sourceTextDigest のみを残し、退避用抜粋を返す。"""
    digest = build_source_text_digest(entry, fallback_digest or entry.get("sourceTextDigest"))
    raw_docs = entry.get("extractedDocuments")
    raw_minutes = entry.get("minutesExcerpt")
    excerpt_rec: dict | None = None
    if raw_docs or (isinstance(raw_minutes, str) and raw_minutes.strip()):
        excerpt_rec = {
            "extractedDocuments": raw_docs or [],
            "minutesExcerpt": raw_minutes or "",
        }

    cleaned = {
        k: v for k, v in entry.items() if k not in ("extractedDocuments", "minutesExcerpt", "_mergedExtractedDigests")
    }
    cleaned["sourceTextDigest"] = digest
    return cleaned, excerpt_rec


def load_existing_excerpts(excerpts_path: Path, legacy_meetings: list[dict]) -> dict[str, dict]:
    """ローカル非公開キャッシュ（source_excerpts.json）および移行前の旧データから抜粋を読み込む。"""
    excerpts: dict[str, dict] = {}
    if excerpts_path.exists():
        try:
            payload = json.loads(excerpts_path.read_text(encoding="utf-8"))
            raw_map = payload.get("excerpts") if isinstance(payload, dict) else {}
            if isinstance(raw_map, dict):
                for mid, rec in raw_map.items():
                    if isinstance(mid, str) and isinstance(rec, dict):
                        excerpts[mid] = {
                            "extractedDocuments": rec.get("extractedDocuments") or [],
                            "minutesExcerpt": rec.get("minutesExcerpt") or "",
                        }
        except Exception:
            pass
    for m in legacy_meetings:
        mid = m.get("id")
        if not isinstance(mid, str) or mid in excerpts:
            continue
        if m.get("extractedDocuments") or (isinstance(m.get("minutesExcerpt"), str) and m.get("minutesExcerpt", "").strip()):
            excerpts[mid] = {
                "extractedDocuments": m.get("extractedDocuments") or [],
                "minutesExcerpt": m.get("minutesExcerpt") or "",
            }
    return excerpts


def compute_content_hash(entry: dict) -> str:
    """URL一覧だけでなく議題・資料メタ・抽出本文ダイジェスト・PDFバイナリSHA・議事録ダイジェストを含めたハッシュを算出する。"""
    pdf_http_meta = (entry.get("httpMeta") or {}).get("pdfs") or {}
    digest = build_source_text_digest(entry, entry.get("sourceTextDigest"))
    # 通信失敗プレースホルダ（excerptHash も pdfSha256 も空）は再取得用であり、contentHash 変動要因には含めない
    extracted_digests = [
        d for d in digest["extractedDocuments"] if isinstance(d, dict) and (d.get("excerptHash") or d.get("pdfSha256"))
    ]
    pdf_sha_map = {
        url: meta.get("sha256", "")
        for url, meta in sorted(pdf_http_meta.items())
        if isinstance(meta, dict) and meta.get("sha256")
    }
    minutes_excerpt_hash = digest["minutesExcerptHash"]
    sig_payload = json.dumps(
        {
            "agenda": entry.get("agenda") or [],
            "docs": [
                {"url": d.get("url", ""), "title": d.get("title", ""), "size": d.get("size", "")}
                for d in entry.get("documents") or []
            ],
            "extractedDocuments": extracted_digests,
            "pdfSha256s": pdf_sha_map,
            "minutesUrl": entry.get("minutesUrl"),
            "minutesExcerptHash": minutes_excerpt_hash,
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(sig_payload.encode("utf-8")).hexdigest()[:12]


def is_recheck_due(prev: dict | None, now: datetime, recheck_days: int) -> bool:
    if prev is None:
        return True
    last_checked = prev.get("lastCheckedAt") or prev.get("lastAttemptedAt")
    if not last_checked:
        return True
    try:
        dt = datetime.fromisoformat(last_checked)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=JST)
        return (now - dt) >= timedelta(days=recheck_days)
    except ValueError:
        return True


def fetch_html(url: str) -> str:
    raw = fetch_bytes(url)
    for enc in ("utf-8", "cp932", "euc-jp"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_japanese_date(text: str) -> str | None:
    norm = unicodedata.normalize("NFKC", text)
    m = re.search(r"令和\s*(\d+|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        if len(m.group(1)) > 4:
            return None
        year = 2019 if m.group(1) == "元" else 2018 + int(m.group(1))
        return sg.valid_iso_date(year, int(m.group(2)), int(m.group(3)))
    m = re.search(r"平成\s*(\d+|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        if len(m.group(1)) > 4:
            return None
        year = 1989 if m.group(1) == "元" else 1988 + int(m.group(1))
        return sg.valid_iso_date(year, int(m.group(2)), int(m.group(3)))
    m = re.search(r"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        return sg.valid_iso_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    return None


def parse_session_number(text: str) -> int | None:
    norm = unicodedata.normalize("NFKC", text)
    # 「第13期 第3回」のように期数と回次が並ぶ場合は「回」直前の数字を採用
    return sg.session_number(norm)


def abs_url(base: str, href: str) -> str:
    href = href.strip()
    if any(c in href for c in "\r\n\t"):
        return href
    try:
        return urllib.parse.urljoin(base, href)
    except ValueError:
        return href


def iter_index_sections(html):
    # 各境界を順に探し、閉じタグが欠けても先頭から探し直さない。
    start = re.compile(r"<h3", re.I)
    middle = re.compile(r"</h3>\s*<ul", re.I)
    end = re.compile(r"</ul>", re.I)
    pos = 0
    while opening := start.search(html, pos):
        h = html.find(">", opening.end())
        if h < 0:
            return
        separator = middle.search(html, h + 1)
        if not separator:
            return
        ul = html.find(">", separator.end())
        if ul < 0:
            return
        closing = end.search(html, ul + 1)
        if not closing:
            return
        yield html[h + 1:separator.start()], html[ul + 1:closing.start()]
        pos = closing.end()


def parse_council_index(council: dict) -> list[dict]:
    primary_url = council.get("gijiListUrl") or council["indexUrl"]
    primary_term = council.get("primaryTerm") or ""
    target_specs: list[tuple[str, str]] = [(primary_url, primary_term)]
    seen_urls: set[str] = {primary_url}
    for extra in council.get("extraGijiListUrls") or []:
        if isinstance(extra, dict):
            u = extra.get("url") or ""
            term = extra.get("term") or ""
        else:
            u = str(extra or "")
            term = ""
        if u and u not in seen_urls:
            seen_urls.add(u)
            target_specs.append((u, term))

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    limit = council.get("limit")

    for url_idx, (target_url, term_label) in enumerate(target_specs):
        try:
            body = fetch_html(target_url)
        except Exception:
            if url_idx == 0:
                raise
            continue

        with sg.time_limit(60):
            matched_h3 = list(iter_index_sections(body))
            if matched_h3:
                for h3_raw, ul_raw in matched_h3:
                    heading = normalize_text(re.sub(r"<[^>]+>", "", h3_raw))
                    session_num = parse_session_number(heading)
                    if session_num is None:
                        continue

                    links: dict[str, str] = {}
                    for href, label_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', ul_raw, re.S | re.I):
                        label = normalize_text(re.sub(r"<[^>]+>", "", label_raw))
                        full = abs_url(target_url, href)
                        if "配付資料" in label or "配布資料" in label:
                            links["materialsUrl"] = full
                        elif "議事録" in label:
                            links["minutesUrl"] = full
                            links["minutesType"] = "議事録"
                        elif "議事要旨" in label:
                            if "minutesUrl" not in links:
                                links["minutesUrl"] = full
                                links["minutesType"] = "議事要旨"
                        elif "開催案内" in label:
                            links["noticeUrl"] = full

                    if not links.get("materialsUrl") and not links.get("minutesUrl") and not links.get("noticeUrl"):
                        continue

                    date_iso = parse_japanese_date(heading) or ""
                    base_id = f"{council['id']}-{session_num}"
                    meeting_id = base_id
                    if meeting_id in seen_ids:
                        suffix = date_iso.replace("-", "") if date_iso else f"p{url_idx + 1}-{len(meetings) + 1}"
                        meeting_id = f"{base_id}-{suffix}"
                    if meeting_id in seen_ids:
                        meeting_id = f"{meeting_id}-{len(meetings) + 1}"
                    seen_ids.add(meeting_id)

                    meetings.append(
                        {
                            "id": meeting_id,
                            "councilId": council["id"],
                            "councilName": council["name"],
                            "councilFullName": council["fullName"],
                            "councilCategory": council["category"],
                            "sessionNumber": session_num,
                            "termLabel": term_label or None,
                            "heading": heading,
                            "date": date_iso,
                            "sourceIndexUrl": council["indexUrl"],
                            "noticeUrl": links.get("noticeUrl"),
                            "materialsUrl": links.get("materialsUrl"),
                            "minutesUrl": links.get("minutesUrl"),
                            "minutesType": links.get("minutesType"),
                        }
                    )
                    if isinstance(limit, int) and limit > 0 and len(meetings) >= limit:
                        return meetings
            else:
                # 政策ページ型（<li><a href="...">令和X年Y月Z日 第N回</a></li> 等）のフォールバック
                for href, label_raw in re.findall(r'<li[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', body, re.S | re.I):
                    heading = normalize_text(re.sub(r"<[^>]+>", "", label_raw))
                    session_num = parse_session_number(heading)
                    date_iso = parse_japanese_date(heading) or ""
                    if session_num is None or not date_iso:
                        continue
                    full = abs_url(target_url, href)
                    if not full.lower().endswith((".htm", ".html")):
                        continue
                    base_id = f"{council['id']}-{session_num}"
                    meeting_id = base_id
                    if meeting_id in seen_ids:
                        meeting_id = f"{base_id}-{date_iso.replace('-', '')}"
                    if meeting_id in seen_ids:
                        meeting_id = f"{meeting_id}-{len(meetings) + 1}"
                    seen_ids.add(meeting_id)

                    meetings.append(
                        {
                            "id": meeting_id,
                            "councilId": council["id"],
                            "councilName": council["name"],
                            "councilFullName": council["fullName"],
                            "councilCategory": council["category"],
                            "sessionNumber": session_num,
                            "termLabel": term_label or None,
                            "heading": heading,
                            "date": date_iso,
                            "sourceIndexUrl": council["indexUrl"],
                            "noticeUrl": None,
                            "materialsUrl": full,
                            "minutesUrl": None,
                            "minutesType": None,
                        }
                    )
                    if isinstance(limit, int) and limit > 0 and len(meetings) >= limit:
                        return meetings

    return meetings


def keep_known_ids(entries: list[dict], previous: list[dict]) -> None:
    """収集済みの会議には、回次とリンクが同じ前回の記録と同じIDを付ける。

    IDは一覧の並び順にも依存する（同じ回次が複数の期にある時）。1件の回次や日付が異常でも、
    他の会議がそのIDを引き継いだり、同じ会議が別IDで二重に載ったりしないようにする。
    """
    fields = ("materialsUrl", "minutesUrl", "noticeUrl")
    owners: dict[str, set[str]] = {}
    numbers = {old["id"]: old.get("sessionNumber") for old in previous}
    for old in previous:
        for url in {old.get(f) for f in fields} - {None, ""}:
            owners.setdefault(url, set()).add(old["id"])
    listed: dict[str, int] = {}
    for entry in entries:
        for url in {entry.get(f) for f in fields} - {None, ""}:
            listed[url] = listed.get(url, 0) + 1

    matched: dict[int, str] = {}
    for i, entry in enumerate(entries):
        for url in (entry.get(f) for f in fields):
            ids = owners.get(url or "", set()) - set(matched.values())
            if len(ids) == 1 and len(owners[url]) == 1 and listed[url] == 1:
                known_id = next(iter(ids))
                if numbers[known_id] == entry["sessionNumber"]:
                    matched[i] = known_id
                    break
    used = set(matched.values())
    for i, entry in enumerate(entries):
        if i in matched:
            entry["id"] = matched[i]
            continue
        base = entry["id"]
        if base in used and entry.get("date"):
            entry["id"] = f"{base}-{entry['date'].replace('-', '')}"
        number = 2
        while entry["id"] in used:
            entry["id"] = f"{base}-n{number}"
            number += 1
        used.add(entry["id"])


def extract_section_text(html_body: str) -> str:
    main = html_body
    m = re.search(r'<div[^>]+id="contentsMain"[^>]*>(.*?)<!--\s*/contentsMain\s*-->', html_body, re.S | re.I)
    if m:
        main = m.group(1)
    main = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", main, flags=re.S | re.I)
    main = re.sub(r"<(br|p|div|li|h[1-6]|tr)[^>]*>", "\n", main, flags=re.I)
    text = re.sub(r"<[^>]+>", "", main)
    return normalize_text(text)


def parse_materials_page(url: str) -> dict:
    return parse_materials_page_html(url, fetch_html(url))


@sg.time_limit(60)
def parse_materials_page_html(url: str, body: str) -> dict:
    title_m = re.search(r"<h1[^>]*>(.*?)</h1>", body, re.S | re.I)
    page_title = normalize_text(re.sub(r"<[^>]+>", "", title_m.group(1))) if title_m else ""

    # 議題抽出（h2/h3 どちらのマークアップにも対応）
    agenda: list[str] = []
    agenda_m = re.search(
        r"<h[23][^>]*>[^<]*議題[^<]*</h[23]>(.*?)(?:<h[23]|<div class=\"plugin\"|<!--\s*/contentsMain)",
        body,
        re.S | re.I,
    )
    if agenda_m:
        items = re.findall(r"<li[^>]*>(.*?)</li>", agenda_m.group(1), re.S | re.I)
        if items:
            agenda = [
                normalize_text(re.sub(r"<[^>]+>", "", it))
                for it in items
                if normalize_text(re.sub(r"<[^>]+>", "", it))
            ]
        else:
            raw_txt = normalize_text(re.sub(r"<[^>]+>", "\n", agenda_m.group(1)))
            agenda = [
                line.strip("・- 0123456789.()（）")
                for line in raw_txt.splitlines()
                if len(line.strip()) > 2
            ][:10]

    # 日付補完（見出しに日付がない場合のみ本文から抽出）
    date_fallback = parse_japanese_date(extract_section_text(body)[:1200])

    # PDFリンク抽出
    pdfs: list[dict] = []
    seen: set[str] = set()
    for href, label_raw in re.findall(r'<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', body, re.S | re.I):
        full = abs_url(url, href)
        if full in seen:
            continue
        seen.add(full)
        label = normalize_text(re.sub(r"<[^>]+>", "", label_raw))
        size_m = re.search(r"\(PDF\s*[:：]\s*([0-9.,]+\s*[KMG]?B)\)", label, re.I)
        size_str = size_m.group(1) if size_m else ""
        clean_title = re.sub(r"\s*\(PDF[^)]*\)", "", label, flags=re.I).strip()
        pdfs.append({"title": clean_title or Path(full).name, "url": full, "size": size_str})

    return {
        "pageTitle": page_title,
        "agenda": agenda,
        "documents": pdfs,
        "dateFallback": date_fallback,
    }


def load_pdf_pages(url: str, expected_sha256: str = "") -> dict[int, str]:
    """
    extract_pdf_text が副次保存した物理ページ辞書（{digest}.pages.json）を読み込む。
    expected_sha256 が指定された場合（または記録があるのに一致しない場合）は、
    抽出元の pdfSha256 が一致するときのみページ辞書を返す。
    """
    if not url:
        return {}
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    pages_path = PDF_CACHE_DIR / f"{digest}.pages.json"
    if not pages_path.exists():
        return {}
    try:
        raw = json.loads(pages_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return {}
        saved_sha = str(raw.get("pdfSha256") or "").strip()
        exp_sha = str(expected_sha256 or "").strip()
        if not exp_sha or not saved_sha or saved_sha != exp_sha:
            return {}
        raw_pages = raw.get("pages")
        if not isinstance(raw_pages, dict):
            return {}
        out: dict[int, str] = {}
        for k, v in raw_pages.items():
            try:
                pno = int(k)
            except (TypeError, ValueError):
                continue
            if pno >= 1 and isinstance(v, str) and v.strip():
                out[pno] = v.strip()
        return out
    except Exception:
        return {}


def save_pdf_pages_from_raw(url: str, raw_pages: list[str], pdf_sha256: str = "") -> dict[int, str]:
    """物理ページ番号（1始まり・空ページもカウント維持）と抽出元 pdfSha256 を {digest}.pages.json へ保存する。"""
    sha = str(pdf_sha256 or "").strip()
    if not sha:
        return {}
    pages: dict[int, str] = {}
    for idx, raw_p in enumerate(raw_pages, start=1):
        cleaned_p = normalize_text(raw_p)
        if cleaned_p:
            pages[idx] = cleaned_p
    if not pages:
        return {}
    PDF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    pages_path = PDF_CACHE_DIR / f"{digest}.pages.json"
    pages_path.write_text(
        json.dumps({"pdfSha256": sha, "pages": {str(k): v for k, v in pages.items()}}, ensure_ascii=False),
        encoding="utf-8",
    )
    return pages


def parse_paginated_pdf_text(text: str, explicit_pages: dict[int, str] | None = None) -> dict[int, str]:
    """
    pdfSha256 検証済みの物理ページ辞書（explicit_pages）のみから {ページ番号: 本文} を返す。
    本文中のテキスト表記（[p.N] や \\f）は改ざん・旧キャッシュ混入の恐れがあるため採用しない。
    """
    if isinstance(explicit_pages, dict) and explicit_pages:
        out: dict[int, str] = {}
        for k, v in explicit_pages.items():
            try:
                pno = int(k)
            except (TypeError, ValueError):
                continue
            if pno >= 1 and isinstance(v, str) and v.strip():
                out[pno] = v.strip()
        return out
    return {}


def format_excerpt_with_page_markers(
    text: str,
    max_chars: int = 3500,
    explicit_pages: dict[int, str] | None = None,
) -> str:
    """
    LLMプロンプト投入直前のみ、物理ページが確定できる本文を [p.N] 付きへ整形する。
    キャッシュ保存や contentHash 計算には使わないため既存ハッシュ互換性を100%維持する。
    """
    pages = parse_paginated_pdf_text(text, explicit_pages=explicit_pages)
    if not pages:
        return (text or "")[:max_chars]
    formatted = "\n\n".join(f"[p.{pno}]\n{body}" for pno, body in sorted(pages.items()))
    return formatted[:max_chars]


def extract_pdf_text(
    url: str,
    max_chars: int = 8000,
    pdf_meta: dict[str, str] | None = None,
    force_recheck: bool = False,
    expected_sha256: str = "",
    expected_excerpt_hash: str = "",
) -> tuple[str, dict[str, str]]:
    PDF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    cache_txt = PDF_CACHE_DIR / f"{digest}.txt"
    prev_meta = dict(pdf_meta or {})
    if cache_txt.exists() and not force_recheck:
        return cache_txt.read_text(encoding="utf-8")[:max_chars], prev_meta

    try:
        data, new_meta, not_modified = fetch_bytes_conditional(
            url,
            etag=prev_meta.get("etag") if cache_txt.exists() else None,
            last_modified=prev_meta.get("lastModified") if cache_txt.exists() else None,
            timeout=30,
        )
    except Exception as exc:
        print(f"  [warn] PDF download failed ({url}): {exc}", file=sys.stderr)
        err_meta = {**prev_meta, "_fetchFailed": True}
        if cache_txt.exists():
            return cache_txt.read_text(encoding="utf-8")[:max_chars], err_meta
        return "", err_meta

    exp_ex_hash = str(expected_excerpt_hash or "").strip()

    def _cache_matches_expected(txt_val: str) -> bool:
        if not exp_ex_hash:
            return True
        return hashlib.sha256(txt_val.encode("utf-8")).hexdigest()[:16] == exp_ex_hash

    if not_modified and cache_txt.exists():
        cached_val = cache_txt.read_text(encoding="utf-8")[:max_chars]
        if _cache_matches_expected(cached_val):
            merged_meta = {**prev_meta, **{k: v for k, v in new_meta.items() if v}}
            return cached_val, merged_meta
        # 期待 excerptHash と不一致のキャッシュは再利用せず無条件取得で再抽出する
        try:
            data, new_meta, _ = fetch_bytes_conditional(url, etag=None, last_modified=None, timeout=30)
        except Exception as exc:
            print(f"  [warn] PDF unconditional re-fetch failed ({url}): {exc}", file=sys.stderr)
            return "", {**prev_meta, "_fetchFailed": True}

    if data is None:
        return "", prev_meta

    exp_sha = str(expected_sha256 or "").strip()
    got_sha = str(new_meta.get("sha256") or "").strip()
    if len(exp_sha) >= 16 and len(got_sha) >= 16 and got_sha != exp_sha:
        # 期待する収集済みSHAと異なる版はキャッシュへ書き込まず保留する
        return "", {**new_meta, "_shaMismatch": True}

    # 同一URLでもサーバーが304を返さず200を返す場合、本文ハッシュ一致かつ期待excerptHash一致なら抽出キャッシュを再利用
    if cache_txt.exists() and prev_meta.get("sha256") and prev_meta.get("sha256") == new_meta.get("sha256"):
        cached_val = cache_txt.read_text(encoding="utf-8")[:max_chars]
        if _cache_matches_expected(cached_val):
            return cached_val, new_meta

    if len(data) > 15 * 1024 * 1024:
        print(f"  [skip] PDF too large ({len(data)//1024//1024}MB): {url}", file=sys.stderr)
        for stale_cache in (cache_txt, PDF_CACHE_DIR / f"{digest}.pages.json"):
            if stale_cache.exists():
                try:
                    stale_cache.unlink()
                except OSError:
                    pass
        return "", new_meta

    extracted = None
    raw_pages_for_sidecar: list[str] = []
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name

    try:
        if shutil.which("pdftotext"):
            try:
                res = subprocess.run(
                    ["pdftotext", "-f", "1", "-l", "15", tmp_path, "-"],
                    capture_output=True,
                    timeout=20,
                )
            except Exception as exc:
                print(f"  [warn] pdftotext failed ({url}): {exc}", file=sys.stderr)
                res = None
            if res is not None and res.returncode == 0:
                extracted = res.stdout.decode("utf-8", errors="replace")
                if "\f" in extracted:
                    split_pages = extracted.split("\f")
                    if split_pages and not split_pages[-1].strip():
                        split_pages.pop()
                    raw_pages_for_sidecar = split_pages
        if extracted is None or not extracted.strip():
            try:
                from pypdf import PdfReader

                reader = PdfReader(tmp_path)
                parts = []
                for page in reader.pages[:12]:
                    parts.append(page.extract_text() or "")
                extracted = "\n".join(parts)
                raw_pages_for_sidecar = parts
            except Exception as exc:
                print(f"  [warn] pypdf fallback failed ({url}): {exc}", file=sys.stderr)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    if extracted is None:
        previous = cache_txt.read_text(encoding="utf-8")[:max_chars] if cache_txt.exists() else ""
        return previous, {**prev_meta, "_fetchFailed": True}

    cleaned = normalize_text(extracted)
    cache_txt.write_text(cleaned, encoding="utf-8")
    if raw_pages_for_sidecar and new_meta.get("sha256"):
        save_pdf_pages_from_raw(url, raw_pages_for_sidecar, pdf_sha256=new_meta["sha256"])
    return cleaned[:max_chars], new_meta


def select_key_pdfs(documents: list[dict], max_docs: int = 5) -> list[dict]:
    primary = [d for d in documents if "参考資料" not in d["title"]]
    secondary = [d for d in documents if "参考資料" in d["title"]]
    return (primary + secondary)[:max_docs]


def main() -> None:
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    skip_pdf = "--no-pdf" in sys.argv
    light_archive = "--archive-light" in sys.argv or skip_pdf

    existing_by_id: dict[str, dict] = {}
    existing_by_council: dict[str, list[dict]] = {}
    legacy_meetings: list[dict] = []
    if OUTPUT_PATH.exists():
        try:
            old = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
            legacy_meetings = old.get("meetings", [])
            for m in legacy_meetings:
                existing_by_id[m["id"]] = m
                existing_by_council.setdefault(m["councilId"], []).append(m)
        except Exception:
            pass
    existing_excerpts = load_existing_excerpts(EXCERPTS_PATH, legacy_meetings)
    saved_excerpts: dict[str, dict] = {}

    all_meetings: list[dict] = []
    ok_councils: list[str] = []
    failed_councils: list[dict] = []
    empty_councils: list[str] = []
    fallback_preserved = 0
    new_count = 0
    updated_count = 0
    refused_urls = []
    delisted = []

    def sanitize(entry):
        dropped = sg.sanitize_meeting_urls(entry)
        refused_urls.extend({"id": entry["id"], "field": field} for field in dropped)
        return dropped

    for council in sources["councils"]:
        if council.get("limit") == 0:
            continue
        cid = council["id"]
        target_url = council.get("gijiListUrl") or council["indexUrl"]
        print(f"[collect] {council['name']} ({target_url})")
        try:
            entries = parse_council_index(council)
        except Exception as exc:
            print(f"  [error] index fetch failed: {exc}", file=sys.stderr)
            prev_items = existing_by_council.get(cid, [])
            if prev_items:
                print(f"  [fallback] preserving {len(prev_items)} existing sessions for {cid}", file=sys.stderr)
                for old_item in prev_items:
                    cleaned_old, exc_old = strip_source_excerpts(old_item)
                    all_meetings.append(cleaned_old)
                    if exc_old:
                        saved_excerpts[cleaned_old["id"]] = exc_old
                    elif cleaned_old["id"] in existing_excerpts:
                        saved_excerpts[cleaned_old["id"]] = existing_excerpts[cleaned_old["id"]]
                fallback_preserved += len(prev_items)
            failed_councils.append({"councilId": cid, "name": council["name"], "url": target_url, "error": str(exc), "preserved": len(prev_items)})
            continue

        keep_known_ids(entries, existing_by_council.get(cid, []))
        if not entries:
            print(f"  [warn] parsed 0 sessions for {cid}; preserving existing sessions if any", file=sys.stderr)
            prev_items = existing_by_council.get(cid, [])
            if prev_items:
                for old_item in prev_items:
                    cleaned_old, exc_old = strip_source_excerpts(old_item)
                    all_meetings.append(cleaned_old)
                    if exc_old:
                        saved_excerpts[cleaned_old["id"]] = exc_old
                    elif cleaned_old["id"] in existing_excerpts:
                        saved_excerpts[cleaned_old["id"]] = existing_excerpts[cleaned_old["id"]]
                fallback_preserved += len(prev_items)
            empty_councils.append(cid)
            continue

        # 前回あったリンクが不正に変わった会議は、下の追記保全で前回の記録をそのまま残す。
        held = {e["id"] for e in entries if sg.lost_link(sanitize(e), existing_by_id.get(e["id"]))}
        oldest = min((e["date"] for e in entries if e.get("date")), default=None)
        fields = ("materialsUrl", "minutesUrl", "noticeUrl")
        listed_urls = {e[k] for e in entries for k in fields if e.get(k)}
        ok_councils.append(cid)
        print(f"  found {len(entries)} sessions")
        entries = [e for e in entries if e["id"] not in held]
        now_dt = datetime.now(JST)
        now_entry_iso = now_dt.isoformat(timespec="seconds")
        recheck_days = int(os.environ.get("COLLECT_RECHECK_DAYS", "7"))
        force_refresh = "--refresh" in sys.argv
        for idx, entry in enumerate(entries):
            prev = existing_by_id.get(entry["id"])
            prev_excerpts = existing_excerpts.get(entry["id"]) or {}
            prev_digest = build_source_text_digest(prev, prev.get("sourceTextDigest")) if prev is not None else None
            entry["lastAttemptedAt"] = now_entry_iso
            prev_http_meta = (prev or {}).get("httpMeta") or {}
            same_urls = (
                prev is not None
                and prev.get("materialsUrl") == entry.get("materialsUrl")
                and prev.get("minutesUrl") == entry.get("minutesUrl")
                and (prev.get("documents") or prev.get("agenda") or (not entry.get("materialsUrl") and not entry.get("noticeUrl")))
            )
            # 直近3件・定期再確認期限到来・--refresh 時は同一URLでも条件付きGETで更新を確認する
            should_recheck = force_refresh or idx < 3 or is_recheck_due(prev, now_dt, recheck_days)
            can_reuse = same_urls and not should_recheck

            if can_reuse:
                entry["pageTitle"] = prev.get("pageTitle", "")
                entry["agenda"] = prev.get("agenda", [])
                entry["documents"] = prev.get("documents", [])
                sanitize(entry)
                entry["sourceTextDigest"] = prev_digest
                entry["httpMeta"] = prev_http_meta
                entry["lastCheckedAt"] = prev.get("lastCheckedAt")
                if not entry["date"] and prev.get("date"):
                    entry["date"] = prev["date"]
            else:
                if prev is None:
                    new_count += 1
                else:
                    updated_count += 1
                http_meta = dict(prev_http_meta)
                check_succeeded = True
                pdf_any_failed = False
                any_succeeded_doc_changed = False
                preserve_prev_pdf_digest = False
                extracted_docs = []
                mat_target = entry.get("materialsUrl") or entry.get("noticeUrl")
                materials_changed = prev is None or prev.get("materialsUrl") != entry.get("materialsUrl")
                docs_list_changed = materials_changed
                if mat_target:
                    try:
                        m_meta = http_meta.get("materials") or {}
                        mat_html, new_m_meta, not_modified = fetch_html_conditional(
                            mat_target,
                            etag=m_meta.get("etag") if same_urls else None,
                            last_modified=m_meta.get("lastModified") if same_urls else None,
                        )
                        if not_modified and prev is not None:
                            entry["pageTitle"] = prev.get("pageTitle", "")
                            entry["agenda"] = prev.get("agenda", [])
                            entry["documents"] = prev.get("documents", [])
                            if not entry["date"] and prev.get("date"):
                                entry["date"] = prev["date"]
                        else:
                            mat = parse_materials_page(mat_target) if mat_html is None else parse_materials_page_html(mat_target, mat_html)
                            entry["pageTitle"] = mat["pageTitle"]
                            entry["agenda"] = mat["agenda"]
                            entry["documents"] = mat["documents"]
                            if not entry["date"] and mat.get("dateFallback"):
                                entry["date"] = mat["dateFallback"]
                            if prev is None:
                                materials_changed = True
                                docs_list_changed = True
                            else:
                                prev_doc_urls = [d.get("url", "") for d in (prev.get("documents") or [])]
                                curr_doc_urls = [d.get("url", "") for d in (entry.get("documents") or [])]
                                docs_list_changed = docs_list_changed or (prev_doc_urls != curr_doc_urls)
                                materials_changed = (
                                    materials_changed
                                    or docs_list_changed
                                    or prev.get("pageTitle", "") != entry["pageTitle"]
                                    or (prev.get("agenda") or []) != entry["agenda"]
                                )
                        # 解析まで済んでから残す。先に残すと、失敗した内容が次回「変更なし」になる。
                        http_meta["materials"] = new_m_meta
                    except Exception as exc:
                        check_succeeded = False
                        if not same_urls:
                            http_meta.pop("materials", None)
                        print(f"    [warn] materials parse failed ({entry['id']}): {exc}", file=sys.stderr)
                        if prev is not None:
                            entry["pageTitle"] = prev.get("pageTitle", "")
                            entry["agenda"] = prev.get("agenda", [])
                            entry["documents"] = prev.get("documents", [])
                        else:
                            entry["pageTitle"] = ""
                            entry["agenda"] = []
                            entry["documents"] = []
                else:
                    entry["pageTitle"] = ""
                    entry["agenda"] = []
                    entry["documents"] = []

                sanitize(entry)
                prev_pdf_http_meta = dict(http_meta.get("pdfs") or {})
                pdf_http_meta = dict(prev_pdf_http_meta)
                prev_extracted_docs = prev_excerpts.get("extractedDocuments") or []
                prev_extracted_by_url = {
                    d.get("url", ""): d for d in prev_extracted_docs if isinstance(d, dict) and d.get("url")
                }
                has_prev_extracted = bool(prev_extracted_docs) or bool((prev_digest or {}).get("hasExtractedDocuments"))
                should_extract_pdfs = bool(
                    not skip_pdf
                    and entry["documents"]
                    and (idx < 3 or force_refresh or (has_prev_extracted and should_recheck))
                )
                if should_extract_pdfs:
                    extracted_docs: list[dict] = []
                    merged_digests: list[dict] = []
                    prev_digest_by_url = {
                        d.get("url", ""): d
                        for d in ((prev_digest or {}).get("extractedDocuments") or [])
                        if isinstance(d, dict) and d.get("url")
                    }
                    selected_key_docs = select_key_pdfs(entry["documents"])
                    selected_urls = {d["url"] for d in selected_key_docs if isinstance(d, dict) and d.get("url")}
                    prev_selected_urls = {
                        d["url"]
                        for d in select_key_pdfs((prev or {}).get("documents") or [])
                        if isinstance(d, dict) and d.get("url")
                    }
                    pdf_any_failed = False
                    any_succeeded_doc_changed = False
                    # HTMLが304でも再確認対象（直近3件・既存抜粋持ちの定期再確認・--refresh）では同一URL PDFの差し替えを条件付きGETで検証する
                    recheck_pdfs = bool(materials_changed or should_recheck or force_refresh)
                    for doc in selected_key_docs:
                        doc_url = doc["url"]
                        prev_ex_for_url = (prev_digest_by_url.get(doc_url) or {}).get("excerptHash", "")
                        extract_kwargs = {
                            "max_chars": 5000,
                            "pdf_meta": pdf_http_meta.get(doc_url) if prev_ex_for_url else None,
                            "force_recheck": recheck_pdfs,
                        }
                        if prev_ex_for_url:
                            try:
                                txt, new_pdf_meta = extract_pdf_text(
                                    doc_url,
                                    expected_excerpt_hash=prev_ex_for_url,
                                    **extract_kwargs,
                                )
                            except TypeError:
                                txt, new_pdf_meta = extract_pdf_text(doc_url, **extract_kwargs)
                        else:
                            txt, new_pdf_meta = extract_pdf_text(doc_url, **extract_kwargs)
                        clean_pdf_meta = dict(new_pdf_meta) if isinstance(new_pdf_meta, dict) else {}
                        doc_failed = bool(clean_pdf_meta.pop("_fetchFailed", False))
                        if doc_failed:
                            pdf_any_failed = True
                            check_succeeded = False
                            # 通信失敗時に extract_pdf_text が返した未検証キャッシュ本文は採用しない
                            txt = ""
                            prev_d = prev_digest_by_url.get(doc_url) or {}
                            has_prev_verified = bool(
                                doc_url in prev_selected_urls
                                and (prev_d.get("excerptHash") or prev_d.get("pdfSha256") or doc_url in prev_pdf_http_meta)
                            )
                            if not has_prev_verified:
                                pdf_http_meta.pop(doc_url, None)
                                url_dig = hashlib.sha256(doc_url.encode("utf-8")).hexdigest()[:16]
                                for stale_p in (PDF_CACHE_DIR / f"{url_dig}.txt", PDF_CACHE_DIR / f"{url_dig}.pages.json"):
                                    if stale_p.exists():
                                        try:
                                            stale_p.unlink()
                                        except OSError:
                                            pass
                            elif doc_url in prev_pdf_http_meta:
                                pdf_http_meta[doc_url] = prev_pdf_http_meta[doc_url]
                        elif clean_pdf_meta:
                            pdf_http_meta[doc_url] = clean_pdf_meta
                            prev_sha = (prev_digest_by_url.get(doc_url) or {}).get("pdfSha256") or (
                                prev_pdf_http_meta.get(doc_url) or {}
                            ).get("sha256", "")
                            new_sha = clean_pdf_meta.get("sha256", "")
                            if new_sha and new_sha != prev_sha:
                                any_succeeded_doc_changed = True
                        if txt:
                            extracted_docs.append({"title": doc["title"], "url": doc_url, "excerpt": txt})
                            new_ex_hash = hashlib.sha256(txt.encode("utf-8")).hexdigest()[:16]
                            prev_ex_hash = (prev_digest_by_url.get(doc_url) or {}).get("excerptHash", "")
                            if new_ex_hash != prev_ex_hash:
                                any_succeeded_doc_changed = True
                            merged_digests.append(
                                {
                                    "url": doc_url,
                                    "excerptHash": new_ex_hash,
                                    "pdfSha256": (pdf_http_meta.get(doc_url) or {}).get("sha256", ""),
                                }
                            )
                        elif doc_failed and has_prev_verified and doc_url in prev_extracted_by_url:
                            prev_doc_rec = prev_extracted_by_url[doc_url]
                            prev_rec_hash = hashlib.sha256((prev_doc_rec.get("excerpt") or "").encode("utf-8")).hexdigest()[:16]
                            expected_ex_hash = (prev_digest_by_url.get(doc_url) or {}).get("excerptHash", "")
                            if expected_ex_hash and prev_rec_hash == expected_ex_hash:
                                extracted_docs.append(prev_doc_rec)
                                merged_digests.append(
                                    {
                                        "url": doc_url,
                                        "excerptHash": prev_rec_hash,
                                        "pdfSha256": (pdf_http_meta.get(doc_url) or {}).get("sha256", ""),
                                    }
                                )
                            elif doc_url in prev_digest_by_url:
                                merged_digests.append(dict(prev_digest_by_url[doc_url]))
                        elif doc_failed:
                            if has_prev_verified and doc_url in prev_digest_by_url:
                                merged_digests.append(dict(prev_digest_by_url[doc_url]))
                            elif not has_prev_verified:
                                merged_digests.append({"url": doc_url, "excerptHash": "", "pdfSha256": ""})
                    preserve_prev_pdf_digest = bool(
                        pdf_any_failed
                        and not docs_list_changed
                        and selected_urls == prev_selected_urls
                        and not any_succeeded_doc_changed
                        and (prev_digest or {}).get("hasExtractedDocuments")
                        and (
                            not extracted_docs
                            or len(extracted_docs) < len((prev_digest or {}).get("extractedDocuments") or [])
                        )
                    )
                    if preserve_prev_pdf_digest:
                        # 資料一覧不変かつPDF取得失敗時は既存ダイジェスト・PDFメタ・contentHashを完全保全する
                        http_meta["pdfs"] = prev_pdf_http_meta
                    else:
                        http_meta["pdfs"] = pdf_http_meta
                        entry["extractedDocuments"] = extracted_docs
                        if pdf_any_failed:
                            entry["_mergedExtractedDigests"] = merged_digests
                elif docs_list_changed and not entry["documents"]:
                    entry["extractedDocuments"] = []

                current_doc_urls = {
                    d["url"] for d in (entry.get("documents") or []) if isinstance(d, dict) and d.get("url")
                }
                if isinstance(http_meta.get("pdfs"), dict):
                    http_meta["pdfs"] = {u: v for u, v in http_meta["pdfs"].items() if u in current_doc_urls}

                prev_minutes_text = prev_excerpts.get("minutesExcerpt") or ""
                if not entry.get("minutesUrl"):
                    entry["minutesExcerpt"] = ""
                elif not light_archive or not entry["agenda"]:
                    try:
                        min_meta = http_meta.get("minutes") or {}
                        need_local_minutes_text = bool((not prev_minutes_text) and idx < 3 and not light_archive)
                        use_min_cond = same_urls and not need_local_minutes_text
                        m_html, new_min_meta, not_modified = fetch_html_conditional(
                            entry["minutesUrl"],
                            etag=min_meta.get("etag") if use_min_cond else None,
                            last_modified=min_meta.get("lastModified") if use_min_cond else None,
                        )
                        if not_modified and prev is not None:
                            pass
                        elif m_html is not None:
                            with sg.time_limit(60):
                                minutes_excerpt = extract_section_text(m_html)[:12000]
                                entry["minutesExcerpt"] = minutes_excerpt
                                if not entry["date"]:
                                    entry["date"] = parse_japanese_date(minutes_excerpt[:1200]) or ""
                                if not entry["agenda"]:
                                    # 議事録冒頭の「議題」行を拾う
                                    ag_m = re.search(r"議題\s*\n(.*?)(?:\n(?:出席者|配付資料|議事|2\.|3\.|4\.|【))", minutes_excerpt[:2500], re.S)
                                    if ag_m:
                                        lines = [
                                            ln.strip("・- 0123456789.()（）")
                                            for ln in ag_m.group(1).splitlines()
                                            if 2 < len(ln.strip()) < 90
                                        ]
                                        entry["agenda"] = lines[:6]
                        http_meta["minutes"] = new_min_meta
                    except Exception as exc:
                        check_succeeded = False
                        if not same_urls:
                            http_meta.pop("minutes", None)
                        print(f"    [warn] minutes fetch failed ({entry['id']}): {exc}", file=sys.stderr)
                entry["httpMeta"] = http_meta
                if prev_digest is not None:
                    entry["sourceTextDigest"] = prev_digest
                entry["lastCheckedAt"] = now_entry_iso if check_succeeded else (prev.get("lastCheckedAt") if prev else None)

            active_doc_urls = {
                d["url"] for d in (entry.get("documents") or []) if isinstance(d, dict) and d.get("url")
            }
            if isinstance(entry.get("httpMeta"), dict) and isinstance(entry["httpMeta"].get("pdfs"), dict):
                entry["httpMeta"] = {
                    **entry["httpMeta"],
                    "pdfs": {u: v for u, v in entry["httpMeta"]["pdfs"].items() if u in active_doc_urls},
                }
            if isinstance(prev_digest, dict):
                filtered_prev_docs = [
                    d
                    for d in (prev_digest.get("extractedDocuments") or [])
                    if isinstance(d, dict) and d.get("url") in active_doc_urls
                ]
                prev_digest = {
                    **prev_digest,
                    "extractedDocuments": filtered_prev_docs,
                    "hasExtractedDocuments": bool(filtered_prev_docs),
                }
                if isinstance(entry.get("sourceTextDigest"), dict):
                    entry["sourceTextDigest"] = prev_digest

            # 見出しの日付が異常で、資料からも補えない時は、前回の日付を使う。
            if not entry["date"] and prev and prev.get("date"):
                entry["date"] = prev["date"]

            if entry.get("minutesUrl"):
                entry["minutesStatus"] = "published"
                detected_at = resolve_minutes_detected_at(prev, True, now_entry_iso)
                if detected_at:
                    entry["minutesDetectedAt"] = detected_at
            elif entry.get("materialsUrl"):
                entry["minutesStatus"] = "pending"
            else:
                entry["minutesStatus"] = "scheduled"

            entry["contentHash"] = compute_content_hash(entry)
            prev_hash = prev.get("contentHash") if prev else None
            if prev_hash and entry["contentHash"] != prev_hash:
                entry["contentHashChangedAt"] = now_entry_iso
            elif prev and prev.get("contentHashChangedAt"):
                entry["contentHashChangedAt"] = prev["contentHashChangedAt"]
            cleaned_entry, excerpt_rec = strip_source_excerpts(entry, prev_digest)
            use_verified_extracted = False if can_reuse else bool(preserve_prev_pdf_digest)
            raw_merged_docs = (
                extracted_docs
                if use_verified_extracted
                else (
                    (excerpt_rec or {}).get("extractedDocuments")
                    if "extractedDocuments" in entry
                    else (prev_excerpts.get("extractedDocuments") or [])
                )
            )
            merged_docs = [
                d for d in (raw_merged_docs or []) if isinstance(d, dict) and d.get("url") in active_doc_urls
            ]
            merged_minutes = (
                (excerpt_rec or {}).get("minutesExcerpt")
                if "minutesExcerpt" in entry
                else (prev_excerpts.get("minutesExcerpt") or "")
            )
            if merged_docs or (isinstance(merged_minutes, str) and merged_minutes.strip()):
                saved_excerpts[cleaned_entry["id"]] = {
                    "extractedDocuments": merged_docs or [],
                    "minutesExcerpt": merged_minutes or "",
                }
            all_meetings.append(cleaned_entry)

        # 文科省の現行ページから過去回次が押し出されても既存収集分を消失させない（追記保全）
        seen_cid_ids = {e["id"] for e in entries}
        for old_item in existing_by_council.get(cid, []):
            if old_item["id"] not in seen_cid_ids:
                if old_item["id"] not in held and oldest and (old_item.get("date") or "") > oldest and not any(
                    old_item.get(k) in listed_urls for k in fields
                ):
                    delisted.append(old_item["id"])
                cleaned_old, exc_old = strip_source_excerpts(old_item)
                all_meetings.append(cleaned_old)
                if exc_old:
                    saved_excerpts[cleaned_old["id"]] = exc_old
                elif cleaned_old["id"] in existing_excerpts:
                    saved_excerpts[cleaned_old["id"]] = existing_excerpts[cleaned_old["id"]]
                fallback_preserved += 1

    all_meetings.sort(key=lambda x: (x.get("date") or "0000-00-00", x.get("sessionNumber") or 0), reverse=True)

    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    payload = {
        "collectedAt": now_iso,
        "meetings": all_meetings,
    }
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    excerpts_payload = {
        "updatedAt": now_iso,
        "excerpts": saved_excerpts,
    }
    EXCERPTS_PATH.write_text(json.dumps(excerpts_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report = {
        "refusedUrls": refused_urls,
        "delistedMeetings": sorted(delisted),
        "collectedAt": now_iso,
        "totalMeetings": len(all_meetings),
        "okCouncils": ok_councils,
        "failedCouncils": failed_councils,
        "emptyCouncils": empty_councils,
        "fallbackPreservedCount": fallback_preserved,
        "newMeetings": new_count,
        "updatedMeetings": updated_count,
    }
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"[done] Collected {len(all_meetings)} meetings "
        f"(new={new_count}, updated={updated_count}, failed_councils={len(failed_councils)}, "
        f"empty_councils={len(empty_councils)}, preserved={fallback_preserved}) -> {OUTPUT_PATH}"
    )


if __name__ == "__main__":
    main()
