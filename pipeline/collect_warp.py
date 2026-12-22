#!/usr/bin/env python3
"""
国立国会図書館インターネット資料収集保存事業（WARP: warp.ndl.go.jp）から、
文部科学省の現行開催状況ページ下部にリンクされている過去回次アーカイブを一括取得し、
data/raw/warp_archive.json に保存する（不変の過去データ用ワンショット／追記バックフィル）。

設計方針:
- 日次更新（pipeline/collect.py）とは分離し、二度と変わらない過去アーカイブを凍結保存する。
- ユーザー向けURLはすべて国立国会図書館の永続識別子形式
  （https://warp.ndl.go.jp/info:ndljp/pid/<PID>/www.mext.go.jp/...）へ正規化する。
- PDF本体はダウンロードせず、公式HTMLから開催日・議題・配付資料リンク・議事録リンクのみ収集する。
"""

from __future__ import annotations

import concurrent.futures
import html as html_lib
import json
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path

import source_guard as sg

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
LIVE_RAW_PATH = ROOT / "data" / "raw" / "meetings_raw.json"
OUT_PATH = ROOT / "data" / "raw" / "warp_archive.json"

USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"
JST = timezone(timedelta(hours=9))
MAX_WORKERS = 6


def normalize_text(text: str) -> str:
    text = html_lib.unescape(text)
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"[ \t\u3000]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def fetch_bytes(url: str, timeout: int = 25, retries: int = 2) -> bytes:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            headers = {"User-Agent": USER_AGENT, "Accept-Encoding": "gzip"}
            with sg.open_official(url, headers, timeout=timeout) as resp:
                raw = sg.read_response(resp)
                return raw
        except Exception as e:
            last_err = e
            if attempt < retries:
                time.sleep(0.5 * (attempt + 1))
    raise last_err  # type: ignore[misc]


def decode_html(raw: bytes) -> str:
    for enc in ("utf-8", "cp932", "euc-jp"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def fetch_html(url: str, timeout: int = 25) -> str:
    return decode_html(fetch_bytes(url, timeout=timeout))


def fetch_warp_inner(warp_pid_url: str) -> tuple[str, str, str]:
    """
    WARP永続URL（info:ndljp/pid/<PID>/...）を開き、pywbフレーム内のアーカイブHTMLを取得する。
    returns: (pid, inner_pywb_url, html_text)
    """
    pid_m = re.search(r"pid/(\d+)", warp_pid_url)
    pid = pid_m.group(1) if pid_m else ""
    headers = {"User-Agent": USER_AGENT}
    with sg.open_official(warp_pid_url, headers, timeout=25) as resp:
        final_url = resp.geturl()
        outer_html = decode_html(sg.read_response(resp))

    m = re.search(r'<iframe[^>]+id="pywb-frame"[^>]+src="([^"]+)"', outer_html, re.I)
    if m:
        inner_url = sg.join_url(final_url, m.group(1))
        inner_html = fetch_html(inner_url, timeout=25)
        return pid, inner_url, inner_html
    return pid, final_url, outer_html


def to_canonical_warp_url(pywb_abs_url: str, pid: str) -> str:
    """
    pywbのフレーム内URL（https://warp.ndl.go.jp/<col>/<ts>/http(s)://www.mext.go.jp/...）を
    永続識別子URL（https://warp.ndl.go.jp/info:ndljp/pid/<PID>/www.mext.go.jp/...）へ正規化する。
    """
    if not pywb_abs_url:
        return ""
    cleaned = pywb_abs_url.replace("http://warp.ndl.go.jp/", "https://warp.ndl.go.jp/")
    # Unwrap any accidentally nested WARP URL
    nested = re.match(
        r"^https://warp\.ndl\.go\.jp/info:ndljp/pid/\d+/(warp\.ndl\.go\.jp/info:ndljp/pid/\d+/.+)$",
        cleaned,
    )
    if nested:
        return "https://" + nested.group(1)
    if "warp.ndl.go.jp/info:ndljp/pid/" in cleaned:
        return cleaned
    m = re.search(r"^https?://warp\.ndl\.go\.jp/\d+/\d+/(?:https?://)?(.+)$", cleaned)
    if m and pid:
        inner = m.group(1)
        if inner.startswith("warp.ndl.go.jp/info:ndljp/pid/"):
            return f"https://{inner}"
        return f"https://warp.ndl.go.jp/info:ndljp/pid/{pid}/{inner}"
    return cleaned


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
    m = re.search(r"(19\d{2}|20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", norm)
    if m:
        return sg.valid_iso_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    return None


def parse_session_number(text: str) -> int | None:
    norm = unicodedata.normalize("NFKC", text)
    return sg.session_number(norm)


def extract_warp_links_from_live(council: dict) -> list[str]:
    check_urls = []
    extras = [
        (e.get("url") if isinstance(e, dict) else e)
        for e in (council.get("extraGijiListUrls") or [])
    ]
    for u in [council.get("gijiListUrl"), council.get("indexUrl"), *extras]:
        if u and "mext.go.jp" in u and u not in check_urls:
            check_urls.append(u)
    found: list[str] = []
    seen: set[str] = set()
    for url in check_urls:
        try:
            html = fetch_html(url)
        except Exception:
            continue
        for href, _lbl in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', html, re.S | re.I):
            if "warp.ndl.go.jp" not in href:
                continue
            full = sg.join_url(url, href.strip()).replace("http://warp.ndl.go.jp/", "https://warp.ndl.go.jp/")
            if full not in seen and "giji_list" in full:
                seen.add(full)
                found.append(full)
    # 新しいPIDを優先するため降順ソート（例: 14438331 -> 11293659）
    def pid_key(u: str) -> int:
        m = re.search(r"pid/(\d+)", u)
        return (sg.bounded_int(m.group(1), 12) or 0) if m else 0
    found.sort(key=pid_key, reverse=True)
    return found


def parse_warp_index_entries(council: dict, pid: str, inner_url: str, body: str) -> list[dict]:
    pattern = re.compile(r"<h3[^>]*>(.*?)</h3>\s*<ul[^>]*>(.*?)</ul>", re.S | re.I)
    entries: list[dict] = []

    for h3_raw, ul_raw in pattern.findall(body):
        heading = normalize_text(re.sub(r"<[^>]+>", "", h3_raw))
        session_num = parse_session_number(heading)
        if session_num is None:
            continue

        links: dict[str, str] = {}
        pywb_links: dict[str, str] = {}
        for href, label_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', ul_raw, re.S | re.I):
            label = normalize_text(re.sub(r"<[^>]+>", "", label_raw))
            pywb_full = sg.join_url(inner_url, href.strip())
            canon_full = to_canonical_warp_url(pywb_full, pid)
            if "配付資料" in label or "配布資料" in label:
                links["materialsUrl"] = canon_full
                pywb_links["materialsUrl"] = pywb_full
            elif "議事録" in label:
                links["minutesUrl"] = canon_full
                pywb_links["minutesUrl"] = pywb_full
                links["minutesType"] = "議事録"
            elif "議事要旨" in label:
                if "minutesUrl" not in links:
                    links["minutesUrl"] = canon_full
                    pywb_links["minutesUrl"] = pywb_full
                    links["minutesType"] = "議事要旨"
            elif "開催案内" in label:
                links["noticeUrl"] = canon_full
                pywb_links["noticeUrl"] = pywb_full

        if not links.get("materialsUrl") and not links.get("minutesUrl") and not links.get("noticeUrl"):
            continue

        date_iso = parse_japanese_date(heading) or ""
        entries.append(
            {
                "id": f"{council['id']}-{session_num}",
                "councilId": council["id"],
                "councilName": council["name"],
                "councilFullName": council["fullName"],
                "councilCategory": council["category"],
                "sessionNumber": session_num,
                "heading": heading,
                "date": date_iso,
                "sourceIndexUrl": to_canonical_warp_url(inner_url, pid),
                "sourceArchive": "ndl-warp",
                "warpPid": pid,
                "noticeUrl": links.get("noticeUrl"),
                "materialsUrl": links.get("materialsUrl"),
                "minutesUrl": links.get("minutesUrl"),
                "minutesType": links.get("minutesType"),
                "_pywbMaterials": pywb_links.get("materialsUrl"),
                "_pywbMinutes": pywb_links.get("minutesUrl"),
            }
        )
    return entries


def extract_agenda_and_docs(pywb_url: str, pid: str) -> dict:
    body = fetch_html(pywb_url, timeout=20)

    # 本文領域のみ抽出（ナビゲーション除外）
    main = body
    m_main = re.search(r'<div[^>]+id="contentsMain"[^>]*>(.*?)<!--\s*/contentsMain\s*-->', body, re.S | re.I)
    if m_main:
        main = m_main.group(1)

    title_m = re.search(r"<h1[^>]*>(.*?)</h1>", body, re.S | re.I)
    page_title = normalize_text(re.sub(r"<[^>]+>", "", title_m.group(1))) if title_m else ""

    # 日付フォールバック（配付資料一覧より前の冒頭メタ領域のみ対象とし、引用答申日を誤抽出しない）
    meta_chunk = re.split(r"(?:4\.|配付資料|資料\s*1)", main[:2000], maxsplit=1)[0]
    plain_head = normalize_text(re.sub(r"<[^>]+>", " ", meta_chunk))
    date_fallback = parse_japanese_date(plain_head)

    # 議題抽出（新旧MEXTマークアップ両対応: 「議題」「議事次第」「議事内容」のみ対象、「議事要旨」「議事録」は除外）
    agenda: list[str] = []
    agenda_m = re.search(
        r"<h[2-4][^>]*>[^<]*(?:議題|議事次第|議事内容)[^<]*</h[2-4]>(.*?)(?:<h[2-4]|<div class=\"plugin\"|<!--\s*/contentsMain|$)",
        main,
        re.S | re.I,
    )
    if agenda_m:
        chunk = agenda_m.group(1)
        items = re.findall(r"<li[^>]*>(.*?)</li>", chunk, re.S | re.I)
        if items:
            agenda = [
                normalize_text(re.sub(r"<[^>]+>", "", it))
                for it in items
                if normalize_text(re.sub(r"<[^>]+>", "", it))
            ]
        else:
            raw_txt = normalize_text(re.sub(r"<[^>]+>", "\n", re.sub(r"<br\s*/?>", "\n", chunk, flags=re.I)))
            agenda = [
                re.sub(r"^[\s・\-●○■□0-9０-９①-⑳\(\)（）\.．、]+", "", line).strip()
                for line in raw_txt.splitlines()
                if len(line.strip()) > 2
            ][:10]
        agenda = [
            a for a in agenda
            if a
            and len(a) <= 180
            and ":委員" not in a
            and "：委員" not in a
            and ":事務局" not in a
            and "：事務局" not in a
            and not a.endswith("あった。")
        ][:12]

    # 資料リンク抽出（PDF優先＋旧時代のHTML配付資料リンクも補完）
    docs: list[dict] = []
    seen_urls: set[str] = set()
    for href, label_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', main, re.S | re.I):
        href_s = href.strip()
        label_clean = normalize_text(re.sub(r"<[^>]+>", "", label_raw))
        if not label_clean or len(label_clean) < 2:
            continue
        is_pdf = ".pdf" in href_s.lower()
        is_doc_html = (
            not is_pdf
            and any(k in label_clean for k in ("資料", "参考", "議事次第", "概要", "報告書", "答申", "まとめ"))
            and ("siryo" in href_s or "b_menu/shingi" in href_s)
            and "giji_list" not in href_s
            and "index.htm" not in href_s
        )
        if not is_pdf and not is_doc_html:
            continue
        pywb_full = sg.join_url(pywb_url, href_s)
        canon_full = to_canonical_warp_url(pywb_full, pid)
        if canon_full in seen_urls:
            continue
        seen_urls.add(canon_full)

        size_m = re.search(r"[（\(]\s*PDF[:：]?\s*([0-9,\.]+\s*[KMG]B)\s*[）\)]", label_clean, re.I)
        size = size_m.group(1) if size_m else ("PDF" if is_pdf else "HTML")
        title = re.sub(r"\s*[（\(]\s*PDF[:：]?[^）\)]*[）\)]\s*", "", label_clean, flags=re.I).strip()
        title = re.sub(r"\s*[（\(]\s*※[^）\)]*[）\)]?\s*", "", title).strip()
        title = re.sub(r"\s*※.*$", "", title).strip()
        while title.endswith("(") or title.endswith("（"):
            title = title[:-1].rstrip()
        if not title:
            title = label_clean
        docs.append({"title": title, "url": canon_full, "size": size})

    return {
        "pageTitle": page_title,
        "dateFallback": date_fallback,
        "agenda": agenda,
        "documents": docs,
    }


def enrich_entry(entry: dict) -> dict:
    pywb_mat = entry.pop("_pywbMaterials", None)
    pywb_min = entry.pop("_pywbMinutes", None)
    pid = entry.get("warpPid", "")

    agenda: list[str] = []
    documents: list[dict] = []
    page_title = ""

    if pywb_mat:
        try:
            info = extract_agenda_and_docs(pywb_mat, pid)
            page_title = info["pageTitle"]
            agenda = info["agenda"]
            documents = info["documents"]
            if not entry.get("date") and info["dateFallback"]:
                entry["date"] = info["dateFallback"]
        except Exception:
            pass

    if (not agenda or not entry.get("date")) and pywb_min:
        try:
            info = extract_agenda_and_docs(pywb_min, pid)
            if not agenda and info["agenda"]:
                agenda = info["agenda"]
            if not documents and info["documents"]:
                documents = info["documents"]
            if not entry.get("date") and info["dateFallback"]:
                entry["date"] = info["dateFallback"]
        except Exception:
            pass

    entry["pageTitle"] = page_title
    entry["agenda"] = agenda
    entry["documents"] = documents
    entry["minutesStatus"] = "published" if entry.get("minutesUrl") else "materials_only"
    return entry


def main() -> None:
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    live_ids: set[str] = set()
    if LIVE_RAW_PATH.exists():
        live_raw = json.loads(LIVE_RAW_PATH.read_text(encoding="utf-8"))
        live_ids = {m["id"] for m in live_raw.get("meetings", [])}

    # 既存WARPキャッシュがあれば再利用（--refresh で再取得）
    refresh = "--refresh" in sys.argv
    cached_by_id: dict[str, dict] = {}
    if OUT_PATH.exists() and not refresh:
        try:
            old = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            cached_by_id = {m["id"]: m for m in old.get("meetings", [])}
        except Exception:
            cached_by_id = {}

    discovered: dict[str, dict] = {}
    summary_per_council: list[str] = []

    for c in sources["councils"]:
        if c["id"] == "diet-mext" or c.get("groupId") == "historical":
            continue
        try:
            warp_urls = extract_warp_links_from_live(c)
        except Exception as e:
            print(f"[warn] {c['id']} live fetch failed: {e}", file=sys.stderr)
            continue
        if not warp_urls:
            continue

        added_for_council = 0
        for wurl in warp_urls:
            try:
                pid, inner_url, body = fetch_warp_inner(wurl)
                entries = parse_warp_index_entries(c, pid, inner_url, body)
                for e in entries:
                    mid = e["id"]
                    if mid in live_ids or mid in discovered:
                        continue
                    discovered[mid] = e
                    added_for_council += 1
            except Exception as exc:
                print(f"[warn] {c['id']} WARP {wurl} failed: {exc}", file=sys.stderr)
        summary_per_council.append(f"{c['id']}={added_for_council}")
        print(f"[warp-index] {c['id']}: +{added_for_council} historical sessions", flush=True)

    # 差分のみ詳細取得（agenda + documents）
    to_fetch: list[dict] = []
    final_records: list[dict] = []
    for mid, entry in discovered.items():
        if mid in cached_by_id:
            final_records.append(cached_by_id[mid])
        else:
            to_fetch.append(entry)

    # 一覧から見つからなくても、保存済みの会議は消さない（保存ページは変わらないので、読めなかっただけとみなす）。
    final_records.extend(m for mid, m in cached_by_id.items() if mid not in discovered and mid not in live_ids)

    print(
        f"[warp] Fetching details for {len(to_fetch)} historical sessions "
        f"(reusing {len(final_records)} cached, skipping {len(live_ids)} live)...",
        flush=True,
    )

    if to_fetch:
        done = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
            futures = [ex.submit(enrich_entry, e) for e in to_fetch]
            for fut in concurrent.futures.as_completed(futures):
                rec = fut.result()
                final_records.append(rec)
                done += 1
                if done % 50 == 0 or done == len(to_fetch):
                    print(f"  [warp] progress {done}/{len(to_fetch)}", flush=True)

    final_records.sort(key=lambda x: (x.get("date") or "0000-00-00", x["sessionNumber"]), reverse=True)

    payload = {
        "collectedAt": datetime.now(JST).isoformat(timespec="seconds"),
        "source": "ndl-warp",
        "counts": summary_per_council,
        "meetings": final_records,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload["meetings"], refused = sg.sanitize_meetings(final_records, cached_by_id)
    if refused:
        print(f"refused URLs: {refused}", file=sys.stderr)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    with_agenda = sum(1 for m in final_records if m.get("agenda"))
    with_docs = sum(1 for m in final_records if m.get("documents"))
    total_docs = sum(len(m.get("documents", [])) for m in final_records)
    dates = sorted([m["date"] for m in final_records if m.get("date")])
    print(
        f"[warp] Saved {OUT_PATH} ({len(final_records)} historical sessions, "
        f"agenda={with_agenda}, with_docs={with_docs}, total_docs={total_docs}, "
        f"span={dates[0] if dates else '-'}..{dates[-1] if dates else '-'})"
    )


if __name__ == "__main__":
    main()
