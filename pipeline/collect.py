#!/usr/bin/env python3
"""
文部科学省の審議会公開HTML（開催状況一覧 giji_list）から、過去回次を含めた
全会議のメタデータ・公式議題・配付資料PDFリンク・公式議事録リンクを収集する。

注意:
- 文科省のRSS利用規約（再配布・サイト作成禁止）を遵守し、RSSは使用せず公開HTMLのみを参照する。
- 原本PDFは再配布せず、公式URLを保持する。
- 既収集済みの直近データ（data/raw/meetings_raw.json）の抽出テキスト・議事録抜粋は保全する。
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

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
RAW_DIR = ROOT / "data" / "raw"
PDF_CACHE_DIR = RAW_DIR / "pdfs"
OUTPUT_PATH = RAW_DIR / "meetings_raw.json"
REPORT_PATH = RAW_DIR / "collect_report.json"

USER_AGENT = "DaigakuPolicyWatch/0.2 (+https://github.com/daigaku-watch)"
JST = timezone(timedelta(hours=9))


def normalize_text(text: str) -> str:
    text = html_lib.unescape(text)
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"[ \t\u3000]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def fetch_bytes(url: str, timeout: int = 25) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_bytes_conditional(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
    timeout: int = 30,
) -> tuple[bytes | None, dict[str, str], bool]:
    """条件付きGETでバイナリを取得する。304 Not Modified の場合は (None, meta, True) を返す。"""
    headers = {"User-Agent": USER_AGENT}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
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


def fetch_html_conditional(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
    timeout: int = 25,
) -> tuple[str | None, dict[str, str], bool]:
    """条件付きGETでHTMLを取得する。304 Not Modified の場合は (None, meta, True) を返す。"""
    headers = {"User-Agent": USER_AGENT}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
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


def resolve_minutes_detected_at(prev: dict | None, has_minutes_url: bool, now_iso: str) -> str | None:
    """議事録公開検知日時を返す（既知の検知日時を保持し、未公開→公開遷移時のみ新規記録する）。"""
    if not has_minutes_url:
        return None
    if prev is not None and prev.get("minutesDetectedAt"):
        return prev.get("minutesDetectedAt")
    if prev is not None and prev.get("minutesStatus") != "published":
        return now_iso
    return None


def compute_content_hash(entry: dict) -> str:
    """URL一覧だけでなく議題・資料メタ・抽出本文・PDFバイナリSHA・議事録抜粋を含めたハッシュを算出する。"""
    pdf_http_meta = (entry.get("httpMeta") or {}).get("pdfs") or {}
    extracted_digests = [
        {
            "url": d.get("url", ""),
            "excerptHash": hashlib.sha256((d.get("excerpt") or "").encode("utf-8")).hexdigest()[:16],
            "pdfSha256": (pdf_http_meta.get(d.get("url", "")) or {}).get("sha256", ""),
        }
        for d in entry.get("extractedDocuments") or []
    ]
    pdf_sha_map = {
        url: meta.get("sha256", "")
        for url, meta in sorted(pdf_http_meta.items())
        if isinstance(meta, dict) and meta.get("sha256")
    }
    minutes_excerpt_hash = hashlib.sha256((entry.get("minutesExcerpt") or "").encode("utf-8")).hexdigest()[:16]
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
        year = 2019 if m.group(1) == "元" else 2018 + int(m.group(1))
        return f"{year:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"平成\s*(\d+|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        year = 1989 if m.group(1) == "元" else 1988 + int(m.group(1))
        return f"{year:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    return None


def parse_session_number(text: str) -> int | None:
    norm = unicodedata.normalize("NFKC", text)
    # 「第13期 第3回」のように期数と回次が並ぶ場合は「回」直前の数字を採用
    m = re.search(r"第\s*(\d+)\s*回", norm)
    return int(m.group(1)) if m else None


def abs_url(base: str, href: str) -> str:
    return urllib.parse.urljoin(base, href.strip())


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

    pattern = re.compile(r"<h3[^>]*>(.*?)</h3>\s*<ul[^>]*>(.*?)</ul>", re.S | re.I)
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

        for h3_raw, ul_raw in pattern.findall(body):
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

    return meetings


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


def extract_pdf_text(
    url: str,
    max_chars: int = 8000,
    pdf_meta: dict[str, str] | None = None,
    force_recheck: bool = False,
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
        if cache_txt.exists():
            return cache_txt.read_text(encoding="utf-8")[:max_chars], prev_meta
        return "", prev_meta

    if not_modified and cache_txt.exists():
        merged_meta = {**prev_meta, **{k: v for k, v in new_meta.items() if v}}
        return cache_txt.read_text(encoding="utf-8")[:max_chars], merged_meta

    if data is None:
        return "", prev_meta

    # 同一URLでもサーバーが304を返さず200を返す場合、本文ハッシュ一致なら抽出キャッシュを再利用
    if cache_txt.exists() and prev_meta.get("sha256") and prev_meta.get("sha256") == new_meta.get("sha256"):
        return cache_txt.read_text(encoding="utf-8")[:max_chars], new_meta

    if len(data) > 15 * 1024 * 1024:
        print(f"  [skip] PDF too large ({len(data)//1024//1024}MB): {url}", file=sys.stderr)
        return "", new_meta

    extracted = ""
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name

    try:
        if shutil.which("pdftotext"):
            res = subprocess.run(
                ["pdftotext", "-f", "1", "-l", "15", tmp_path, "-"],
                capture_output=True,
                timeout=20,
            )
            if res.returncode == 0:
                extracted = res.stdout.decode("utf-8", errors="replace")
        if not extracted.strip():
            try:
                from pypdf import PdfReader

                reader = PdfReader(tmp_path)
                parts = []
                for page in reader.pages[:12]:
                    parts.append(page.extract_text() or "")
                extracted = "\n".join(parts)
            except Exception as exc:
                print(f"  [warn] pypdf fallback failed ({url}): {exc}", file=sys.stderr)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    cleaned = normalize_text(extracted)
    cache_txt.write_text(cleaned, encoding="utf-8")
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
    if OUTPUT_PATH.exists():
        try:
            old = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
            for m in old.get("meetings", []):
                existing_by_id[m["id"]] = m
                existing_by_council.setdefault(m["councilId"], []).append(m)
        except Exception:
            pass

    all_meetings: list[dict] = []
    ok_councils: list[str] = []
    failed_councils: list[dict] = []
    empty_councils: list[str] = []
    fallback_preserved = 0
    new_count = 0
    updated_count = 0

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
                all_meetings.extend(prev_items)
                fallback_preserved += len(prev_items)
            failed_councils.append({"councilId": cid, "name": council["name"], "url": target_url, "error": str(exc), "preserved": len(prev_items)})
            continue

        if not entries:
            print(f"  [warn] parsed 0 sessions for {cid}; preserving existing sessions if any", file=sys.stderr)
            prev_items = existing_by_council.get(cid, [])
            if prev_items:
                all_meetings.extend(prev_items)
                fallback_preserved += len(prev_items)
            empty_councils.append(cid)
            continue

        ok_councils.append(cid)
        print(f"  found {len(entries)} sessions")
        now_dt = datetime.now(JST)
        now_entry_iso = now_dt.isoformat(timespec="seconds")
        recheck_days = int(os.environ.get("COLLECT_RECHECK_DAYS", "7"))
        force_refresh = "--refresh" in sys.argv
        for idx, entry in enumerate(entries):
            prev = existing_by_id.get(entry["id"])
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
                entry["extractedDocuments"] = prev.get("extractedDocuments", [])
                entry["minutesExcerpt"] = prev.get("minutesExcerpt", "")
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
                mat_target = entry.get("materialsUrl") or entry.get("noticeUrl")
                materials_changed = prev is None or prev.get("materialsUrl") != entry.get("materialsUrl")
                if mat_target:
                    try:
                        m_meta = http_meta.get("materials") or {}
                        mat_html, new_m_meta, not_modified = fetch_html_conditional(
                            mat_target,
                            etag=m_meta.get("etag") if same_urls else None,
                            last_modified=m_meta.get("lastModified") if same_urls else None,
                        )
                        http_meta["materials"] = new_m_meta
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
                            materials_changed = True
                    except Exception as exc:
                        check_succeeded = False
                        print(f"    [warn] materials parse failed ({entry['id']}): {exc}", file=sys.stderr)
                        if prev is not None:
                            entry["pageTitle"] = prev.get("pageTitle", "")
                            entry["agenda"] = prev.get("agenda", [])
                            entry["documents"] = prev.get("documents", [])
                        else:
                            entry["pageTitle"] = ""
                            entry["agenda"] = []
                            entry["documents"] = []
                    time.sleep(0.12)
                else:
                    entry["pageTitle"] = ""
                    entry["agenda"] = []
                    entry["documents"] = []

                extracted_docs: list[dict] = []
                pdf_http_meta = dict(http_meta.get("pdfs") or {})
                has_prev_extracted = bool(prev is not None and prev.get("extractedDocuments"))
                should_extract_pdfs = bool(
                    not skip_pdf
                    and entry["documents"]
                    and (idx < 3 or force_refresh or (has_prev_extracted and should_recheck))
                )
                if should_extract_pdfs:
                    # HTMLが304でも再確認対象（直近3件・既存抜粋持ちの定期再確認・--refresh）では同一URL PDFの差し替えを条件付きGETで検証する
                    recheck_pdfs = bool(materials_changed or should_recheck or force_refresh)
                    for doc in select_key_pdfs(entry["documents"]):
                        txt, new_pdf_meta = extract_pdf_text(
                            doc["url"],
                            max_chars=5000,
                            pdf_meta=pdf_http_meta.get(doc["url"]),
                            force_recheck=recheck_pdfs,
                        )
                        if new_pdf_meta:
                            pdf_http_meta[doc["url"]] = new_pdf_meta
                        if txt:
                            extracted_docs.append({"title": doc["title"], "url": doc["url"], "excerpt": txt})
                    http_meta["pdfs"] = pdf_http_meta
                elif has_prev_extracted:
                    extracted_docs = prev.get("extractedDocuments", [])
                entry["extractedDocuments"] = extracted_docs

                minutes_excerpt = ""
                if entry.get("minutesUrl") and (not light_archive or not entry["agenda"]):
                    try:
                        min_meta = http_meta.get("minutes") or {}
                        m_html, new_min_meta, not_modified = fetch_html_conditional(
                            entry["minutesUrl"],
                            etag=min_meta.get("etag") if same_urls else None,
                            last_modified=min_meta.get("lastModified") if same_urls else None,
                        )
                        http_meta["minutes"] = new_min_meta
                        if not_modified and prev is not None:
                            minutes_excerpt = prev.get("minutesExcerpt", "")
                        elif m_html is not None:
                            minutes_excerpt = extract_section_text(m_html)[:12000]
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
                        time.sleep(0.12)
                    except Exception as exc:
                        check_succeeded = False
                        print(f"    [warn] minutes fetch failed ({entry['id']}): {exc}", file=sys.stderr)
                        if prev is not None:
                            minutes_excerpt = prev.get("minutesExcerpt", "")
                elif prev is not None:
                    minutes_excerpt = prev.get("minutesExcerpt", "")
                entry["minutesExcerpt"] = minutes_excerpt
                entry["httpMeta"] = http_meta
                entry["lastCheckedAt"] = now_entry_iso if check_succeeded else (prev.get("lastCheckedAt") if prev else None)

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
            all_meetings.append(entry)

        # 文科省の現行ページから過去回次が押し出されても既存収集分を消失させない（追記保全）
        seen_cid_ids = {e["id"] for e in entries}
        for old_item in existing_by_council.get(cid, []):
            if old_item["id"] not in seen_cid_ids:
                all_meetings.append(old_item)
                fallback_preserved += 1

    all_meetings.sort(key=lambda x: (x.get("date") or "0000-00-00", x.get("sessionNumber") or 0), reverse=True)

    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    payload = {
        "collectedAt": now_iso,
        "meetings": all_meetings,
    }
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report = {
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
