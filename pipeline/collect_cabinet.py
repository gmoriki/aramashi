#!/usr/bin/env python3
"""
文部科学省以外の府省庁・内閣（他府省・内閣）における大学・高等教育政策に関わる
主要審議会・会議の公開HTMLから開催履歴・公式議題・配付資料PDFリンク・議事録リンクを収集し、
data/raw/cabinet_archive.json に保存する。

対象（4会議体）:
  1. 内閣府 総合科学技術・イノベーション会議（CSTI 本会議）
     https://www8.cao.go.jp/cstp/giji.html（令和5〜8年度＋過去年度WARP）
  2. 内閣官房 教育未来創造会議
     https://www.cas.go.jp/jp/seisaku/kyouikumirai/kaisai.html
  3. 内閣官房 デジタル行財政改革会議
     https://www.cas.go.jp/jp/seisaku/digital_gyozaikaikaku/index.html
  4. 財務省 財政制度等審議会 財政制度分科会（文教・科学技術・予算建議関連回）
     https://www.mof.go.jp/about_mof/councils/fiscal_system_council/sub-of_fiscal_system/proceedings/index.html
"""

from __future__ import annotations

import gzip
import html as html_lib
import json
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "raw" / "cabinet_archive.json"

USER_AGENT = "DaigakuPolicyWatch/0.2 (+https://aramashi.app)"
JST = timezone(timedelta(hours=9))


def normalize_text(text: str) -> str:
    text = html_lib.unescape(text)
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"[ \t\u3000]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def fetch_html(url: str, timeout: int = 20, retries: int = 3) -> str:
    last_exc: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": USER_AGENT, "Accept-Encoding": "gzip"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                if (resp.headers.get("Content-Encoding") or "").lower() == "gzip" or raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
            for enc in ("utf-8", "cp932", "euc-jp"):
                try:
                    return raw.decode(enc)
                except UnicodeDecodeError:
                    continue
            return raw.decode("utf-8", errors="replace")
        except Exception as exc:
            last_exc = exc
            if attempt + 1 < retries:
                time.sleep(0.7 * (attempt + 1))
    assert last_exc is not None
    raise last_exc


def fetch_html_with_warp(url: str, timeout: int = 20) -> tuple[str, str]:
    """通常URLまたはWARP(pywb iframe)を開き、(final_inner_url, html) を返す。"""
    body = fetch_html(url, timeout=timeout)
    if "warp.ndl.go.jp" in url:
        m = re.search(r'<iframe[^>]+id="pywb-frame"[^>]+src="([^"]+)"', body, re.I)
        if m:
            inner_url = urllib.parse.urljoin(url, m.group(1))
            return inner_url, fetch_html(inner_url, timeout=timeout)
    return url, body


def normalize_warp_url(url: str) -> str:
    if not url or "warp.ndl.go.jp" not in url:
        return url
    u = url.replace("http://warp.ndl.go.jp/", "https://warp.ndl.go.jp/")
    m = re.match(r"^https://warp\.ndl\.go\.jp/\d+/(\d+)/(https?://.+)$", u)
    if m:
        return f"https://warp.ndl.go.jp/web/{m.group(1)}/{m.group(2)}"
    return u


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


def parse_pdfs_and_agenda(page_url: str) -> tuple[list[str], list[dict]]:
    try:
        body = fetch_html(page_url, timeout=18)
    except Exception:
        return [], []
    # 議題抽出
    agenda: list[str] = []
    ag_m = re.search(
        r"<h[2-4][^>]*>[^<]*(?:議事|議題)[^<]*</h[2-4]>(.*?)(?:<h[2-4]|<table|$)",
        body,
        re.S | re.I,
    )
    if ag_m:
        items = re.findall(r"<li[^>]*>(.*?)</li>", ag_m.group(1), re.S | re.I)
        if items:
            agenda = [
                normalize_text(re.sub(r"<[^>]+>", "", it))
                for it in items
                if 2 < len(normalize_text(re.sub(r"<[^>]+>", "", it))) < 140
            ][:8]
        else:
            raw_txt = normalize_text(re.sub(r"<[^>]+>", "\n", re.sub(r"<br\s*/?>", "\n", ag_m.group(1), flags=re.I)))
            agenda = [
                re.sub(r"^[\s・\-●○■□0-9①-⑳\(\)（）\.．、]+", "", ln).strip()
                for ln in raw_txt.splitlines()
                if 2 < len(ln.strip()) < 140
            ][:8]

    # PDFリンク抽出
    docs: list[dict] = []
    seen: set[str] = set()
    for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', body, re.S | re.I):
        full = urllib.parse.urljoin(page_url, href.strip())
        if full in seen or any(skip in full.lower() for skip in ("kantei.go.jp/jp/forms", "privacy", "sitemap")):
            continue
        seen.add(full)
        lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
        size_m = re.search(r"[（\(]\s*(?:PDF(?:形式)?\s*[:：／/]\s*)?([0-9.,]+\s*[KMG]B)\s*[）\)]", lbl, re.I)
        size = size_m.group(1) if size_m else "PDF"
        title = re.sub(r"\s*[（\(]\s*PDF[^）\)]*[）\)]\s*", "", lbl, flags=re.I).strip()
        title = re.sub(r"\s*PDF形式[:：]?\s*[0-9.,]+\s*[KMG]B", "", title, flags=re.I).strip()
        if not title or title in ("PDF", "議事録"):
            title = lbl or Path(urllib.parse.urlparse(full).path).name
        docs.append({"title": title, "url": full, "size": size})
    return agenda, docs[:30]


def collect_csti(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www8.cao.go.jp/cstp/giji.html"
    html = fetch_html(index_url)
    year_urls: list[str] = []
    for href in re.findall(r'href="([^"]*giji_(?:r\d+|h\d+)\.html)"', html, re.I):
        full = urllib.parse.urljoin(index_url, href.strip())
        if "warp.ndl.go.jp" in full:
            # 現行4年度（R5〜R8）は直取得、R2〜R4 WARPも対応
            if full not in year_urls and any(k in full for k in ("giji_r4", "giji_r3", "giji_r2", "giji_h31")):
                year_urls.append(full)
        else:
            if full not in year_urls:
                year_urls.append(full)

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    for yurl in year_urls:
        is_warp = "warp.ndl.go.jp" in yurl
        try:
            inner_url, body = fetch_html_with_warp(yurl)
        except Exception as exc:
            print(f"  [warn] CSTI {yurl} failed: {exc}", file=sys.stderr)
            continue

        # 2行ペア構造（行1: 会議名+日付+議事要旨+配布資料, 行2: ol>li議題）
        trs = re.findall(r"<tr[^>]*>(.*?)</tr>", body, re.S | re.I)
        i = 0
        while i < len(trs):
            tr = trs[i]
            plain = normalize_text(re.sub(r"<[^>]+>", " ", tr))
            m_num = re.search(r"第\s*(\d+)\s*回", plain)
            date_iso = parse_japanese_date(plain)
            if not m_num or not date_iso:
                i += 1
                continue
            session_num = int(m_num.group(1))
            mid = f"csti-plenary-{session_num}"
            if mid in seen_ids:
                i += 1
                continue
            seen_ids.add(mid)

            minutes_url = None
            materials_url = None
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tr, re.S | re.I):
                full = normalize_warp_url(urllib.parse.urljoin(inner_url, href.strip()))
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                if ".pdf" in href.lower() and not minutes_url:
                    minutes_url = full
                elif "配布資料" in lbl or "配付資料" in lbl or "haihu" in href.lower():
                    materials_url = full

            agenda: list[str] = []
            if i + 1 < len(trs):
                next_tr = trs[i + 1]
                lis = re.findall(r"<li[^>]*>(.*?)</li>", next_tr, re.S | re.I)
                if lis:
                    agenda = [normalize_text(re.sub(r"<[^>]+>", "", li)) for li in lis if normalize_text(re.sub(r"<[^>]+>", "", li))]
                    i += 1

            prev = cached.get(mid)
            if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
                docs = prev["documents"]
            elif materials_url and not is_warp:
                ag2, docs = parse_pdfs_and_agenda(materials_url)
                if not agenda and ag2:
                    agenda = ag2
                time.sleep(0.1)
            else:
                docs = []

            meetings.append(
                {
                    "id": mid,
                    "councilId": "csti-plenary",
                    "councilName": "内閣府 CSTI 本会議",
                    "councilFullName": "内閣府 総合科学技術・イノベーション会議（本会議）",
                    "councilCategory": "内閣府・科学技術",
                    "sessionNumber": session_num,
                    "heading": f"第{session_num}回総合科学技術・イノベーション会議（{date_iso}）",
                    "date": date_iso,
                    "agenda": agenda,
                    "documents": docs,
                    "sourceIndexUrl": index_url,
                    "sourceArchive": "ndl-warp" if is_warp else None,
                    "noticeUrl": None,
                    "materialsUrl": materials_url,
                    "minutesUrl": minutes_url,
                    "minutesType": "議事要旨" if minutes_url else None,
                    "minutesStatus": "published" if minutes_url else ("materials_only" if is_warp else "pending"),
                }
            )
            i += 1

    print(f"[cabinet] csti-plenary: collected {len(meetings)} sessions", flush=True)
    return meetings


def collect_cas_table(
    cid: str,
    name: str,
    full_name: str,
    category: str,
    index_url: str,
    cached: dict[str, dict],
) -> list[dict]:
    html = fetch_html(index_url)
    tables = re.findall(r'<table[^>]*class="[^"]*tbl_giji[^"]*"[^>]*>(.*?)</table>', html, re.S | re.I)
    # 最初の tbl_giji テーブルのみを本会議の開催状況として扱う（ページ下部の別分科会・対話テーブル混入を防止）
    tables = tables[:1]
    meetings: list[dict] = []
    seen_ids: set[str] = set()
    for tbl in tables:
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S | re.I):
            tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)
            if len(tds) < 3:
                continue
            col0 = normalize_text(re.sub(r"<[^>]+>", " ", tds[0]))
            col1 = normalize_text(re.sub(r"<[^>]+>", " ", tds[1]))
            m_num = re.search(r"第\s*(\d+)\s*回", col0)
            date_iso = parse_japanese_date(col1)
            if not m_num or not date_iso:
                continue
            session_num = int(m_num.group(1))
            mid = f"{cid}-{session_num}"
            if mid in seen_ids:
                continue
            seen_ids.add(mid)

            materials_url = None
            minutes_url = None
            shidai_pdf = None
            for td in tds[2:]:
                # 内閣官房HTMLの一部で閉じタグ </a> が欠落しているため、</a> またはセル末尾まで許容する
                for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)(?:</a>|$)', td, re.S | re.I):
                    full = urllib.parse.urljoin(index_url, href.strip())
                    lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                    if "議事録" in lbl or "議事要旨" in lbl or "gijiroku" in href.lower():
                        minutes_url = full
                    elif "議事次第" in lbl and ".pdf" in href.lower():
                        shidai_pdf = full
                    elif ".html" in href.lower() or "資料" in lbl:
                        if not materials_url:
                            materials_url = full

            prev = cached.get(mid)
            if prev and prev.get("materialsUrl") == materials_url and (prev.get("documents") or prev.get("agenda")):
                agenda = prev.get("agenda", [])
                docs = prev.get("documents", [])
            elif materials_url:
                agenda, docs = parse_pdfs_and_agenda(materials_url)
                time.sleep(0.1)
            else:
                agenda, docs = [], []

            if shidai_pdf and not any(d["url"] == shidai_pdf for d in docs):
                docs.insert(0, {"title": "議事次第", "url": shidai_pdf, "size": "PDF"})

            meetings.append(
                {
                    "id": mid,
                    "councilId": cid,
                    "councilName": name,
                    "councilFullName": full_name,
                    "councilCategory": category,
                    "sessionNumber": session_num,
                    "heading": f"{name} 第{session_num}回（{date_iso}）",
                    "date": date_iso,
                    "agenda": agenda,
                    "documents": docs,
                    "sourceIndexUrl": index_url,
                    "sourceArchive": None,
                    "noticeUrl": None,
                    "materialsUrl": materials_url or shidai_pdf,
                    "minutesUrl": minutes_url,
                    "minutesType": "議事要旨・議事録" if minutes_url else None,
                    "minutesStatus": "published" if minutes_url else "pending",
                }
            )
    print(f"[cabinet] {cid}: collected {len(meetings)} sessions", flush=True)
    return meetings


def collect_mof_fiscal(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www.mof.go.jp/about_mof/councils/fiscal_system_council/sub-of_fiscal_system/proceedings/index.html"
    live_html = fetch_html(index_url)
    sources_to_scan: list[tuple[str, str, bool]] = [(index_url, live_html, False)]

    warp_m = re.search(r'href="(https?://warp\.ndl\.go\.jp[^"]+proceedings/index\.html)"', live_html, re.I)
    if warp_m:
        try:
            inner_u, warp_html = fetch_html_with_warp(warp_m.group(1))
            sources_to_scan.append((inner_u, warp_html, True))
        except Exception as exc:
            print(f"  [warn] MOF WARP failed: {exc}", file=sys.stderr)

    meetings: list[dict] = []
    seen_dates: set[str] = set()
    matched_rows: list[tuple[str, str, str, str, str | None, str | None, str | None, bool]] = []
    for base_url, html, is_warp in sources_to_scan:
        rows = re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I)
        for tr in rows:
            tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)
            if len(tds) < 4:
                continue
            date_iso = parse_japanese_date(normalize_text(re.sub(r"<[^>]+>", " ", tds[0])))
            if not date_iso or date_iso in seen_dates:
                continue
            agenda_txt = normalize_text(re.sub(r"<br\s*/?>", "\n", tds[1], flags=re.I))
            agenda_txt = normalize_text(re.sub(r"<[^>]+>", "", agenda_txt))
            col2_txt = normalize_text(re.sub(r"<[^>]+>", " ", tds[2]))
            if not any(k in (agenda_txt + " " + col2_txt) for k in ("文教", "科学技術", "大学", "教育", "建議")):
                continue
            seen_dates.add(date_iso)

            materials_url = None
            kengi_url = None
            kengi_title = ""
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[2], re.S | re.I):
                full = normalize_warp_url(urllib.parse.urljoin(base_url, href.strip()))
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                if "提出資料" in lbl or "material/" in href:
                    materials_url = full
                elif "建議" in lbl or "report/" in href:
                    kengi_url = full
                    kengi_title = lbl

            minutes_url = None
            minutes_type = None
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[3], re.S | re.I):
                full = normalize_warp_url(urllib.parse.urljoin(base_url, href.strip()))
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                if "議事録" in lbl:
                    minutes_url = full
                    minutes_type = "議事録"
                elif "議事要旨" in lbl and not minutes_url:
                    minutes_url = full
                    minutes_type = "議事要旨"

            matched_rows.append((date_iso, agenda_txt, kengi_title, minutes_type or "", materials_url, kengi_url, minutes_url, is_warp))

    matched_rows.sort(key=lambda x: x[0])
    seen_ids: set[str] = set()
    for idx, (date_iso, agenda_txt, kengi_title, minutes_type, materials_url, kengi_url, minutes_url, is_warp) in enumerate(matched_rows, 1):
        mid = f"zaisei-shingi-{date_iso.replace('-', '')}"
        if mid in seen_ids:
            continue
        seen_ids.add(mid)

        agenda = [
            re.sub(r"^[\s・\-●○]+", "", ln).strip()
            for ln in agenda_txt.splitlines()
            if ln.strip()
        ]
        if kengi_title and kengi_title not in agenda:
            agenda.insert(0, kengi_title)

        prev = cached.get(mid)
        if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
            docs = prev["documents"]
        elif materials_url and not is_warp:
            _, docs = parse_pdfs_and_agenda(materials_url)
            time.sleep(0.1)
        else:
            docs = []
        if kengi_url and not any(d["url"] == kengi_url for d in docs):
            docs.insert(0, {"title": kengi_title or "財政制度等審議会 建議", "url": kengi_url, "size": "HTML"})

        meetings.append(
            {
                "id": mid,
                "councilId": "zaisei-shingi",
                "councilName": "財務省 財政制度分科会",
                "councilFullName": "財務省 財政制度等審議会 財政制度分科会（文教・科学技術／建議）",
                "councilCategory": "財務省・予算建議",
                "sessionNumber": idx,
                "heading": f"財政制度分科会（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs,
                "sourceIndexUrl": index_url,
                "sourceArchive": "ndl-warp" if is_warp else None,
                "noticeUrl": None,
                "materialsUrl": materials_url or kengi_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type or None,
                "minutesStatus": "published" if minutes_url else ("materials_only" if (is_warp or date_iso < "2024-01-01") else "pending"),
            }
        )

    print(f"[cabinet] zaisei-shingi: collected {len(meetings)} sessions (文教・科学技術/建議)", flush=True)
    return meetings


def main() -> None:
    cached: dict[str, dict] = {}
    if OUT_PATH.exists():
        try:
            old = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            cached = {m["id"]: m for m in old.get("meetings", [])}
        except Exception:
            pass

    all_meetings: list[dict] = []
    all_meetings.extend(collect_csti(cached))
    all_meetings.extend(
        collect_cas_table(
            "kyouiku-mirai",
            "内閣官房 教育未来創造会議",
            "内閣官房 教育未来創造会議",
            "内閣官房・高等教育戦略",
            "https://www.cas.go.jp/jp/seisaku/kyouikumirai/kaisai.html",
            cached,
        )
    )
    all_meetings.extend(
        collect_cas_table(
            "digital-gyozai",
            "内閣官房 デジタル行財政改革会議",
            "内閣官房 デジタル行財政改革会議",
            "内閣官房・教育DX",
            "https://www.cas.go.jp/jp/seisaku/digital_gyozaikaikaku/index.html",
            cached,
        )
    )
    all_meetings.extend(collect_mof_fiscal(cached))

    all_meetings.sort(key=lambda x: (x.get("date") or "", x.get("sessionNumber") or 0), reverse=True)
    dates = sorted([m["date"] for m in all_meetings if m.get("date")])
    payload = {
        "collectedAt": datetime.now(JST).isoformat(timespec="seconds"),
        "source": "cabinet-cao-cas-mof",
        "count": len(all_meetings),
        "span": f"{dates[0]}..{dates[-1]}" if dates else "",
        "meetings": all_meetings,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[cabinet] Saved {OUT_PATH} ({len(all_meetings)} sessions, span={payload['span']})")


if __name__ == "__main__":
    main()
