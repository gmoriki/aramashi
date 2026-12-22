#!/usr/bin/env python3
"""
文部科学省以外の府省庁・内閣（他府省・内閣）における大学・高等教育政策に関わる
主要審議会・会議の公開HTMLから開催履歴・公式議題・配付資料PDFリンク・議事録リンクを収集し、
data/raw/cabinet_archive.json に保存する。

対象（11会議体）:
  1. 内閣府 総合科学技術・イノベーション会議（CSTI 本会議）
     https://www8.cao.go.jp/cstp/giji.html（令和5〜8年度＋過去年度WARP）
  2. 内閣官房 教育未来創造会議
     https://www.cas.go.jp/jp/seisaku/kyouikumirai/kaisai.html
  3. デジタル庁 AI・デジタル改革推進会議（旧デジタル行財政改革会議の2026年10月後継）
     https://www.digital.go.jp/councils/ai_digital
  4. 内閣官房 デジタル行財政改革会議（2026年10月廃止・既存アーカイブ保全）
     https://www.cas.go.jp/jp/seisaku/digital_gyozaikaikaku/index.html
  5. 財務省 財政制度等審議会 財政制度分科会（文教・科学技術・予算建議関連回）
     https://www.mof.go.jp/about_mof/councils/fiscal_system_council/sub-of_fiscal_system/proceedings/index.html
  6. 内閣府 規制改革推進会議（全WG一覧から大学・高等教育関連回を行単位フィルタ）
     https://www8.cao.go.jp/kisei-kaikaku/kisei/meeting/meeting.html
  7. 内閣官房 地域未来戦略本部事務局 地方大学・産業創生法の施行状況検討等に係る有識者会議
     https://www.chisou.go.jp/sousei/meeting/index.html
  8. 内閣府 経済財政諮問会議（大学・高等教育・骨太方針関連回）
     https://www5.cao.go.jp/keizai-shimon/kaigi/minutes/2026/index.html
  9. 内閣府 経済財政諮問会議 経済社会の活力WG（wg7）
     https://www5.cao.go.jp/keizai-shimon/kaigi/special/reform/wg7/index.html
 10. 内閣府 CSTI 有識者議員会合（大学・研究力・EPOCH関連回）
     https://www8.cao.go.jp/cstp/gaiyo/yusikisha/index2026.html
 11. 内閣官房 日本成長戦略会議（大学・人材育成・実行計画関連回）
     https://www.cas.go.jp/jp/seisaku/nipponseichosenryaku/index.html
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

USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"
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
    m = re.search(
        r"令和\s*(\d+|元)\s*年(?:\s*[（\(]\s*\d{4}\s*年?\s*[）\)])?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日",
        norm,
    )
    if m:
        year = 2019 if m.group(1) == "元" else 2018 + int(m.group(1))
        return f"{year:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(
        r"平成\s*(\d+|元)\s*年(?:\s*[（\(]\s*\d{4}\s*年?\s*[）\)])?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日",
        norm,
    )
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


collect_errors: list[dict] = []


def record_error(cid, source, error, *, auxiliary=False):
    entry = {"councilId": cid, "source": source, "error": str(error) or type(error).__name__}
    if auxiliary:
        entry["auxiliary"] = True
    collect_errors.append(entry)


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
            record_error("csti-plenary", yurl, exc)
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


def preserve_cached_council(cid: str, cached: dict[str, dict]) -> list[dict]:
    preserved = [m for m in cached.values() if m.get("councilId") == cid]
    preserved.sort(key=lambda x: (x.get("date") or "", x.get("sessionNumber") or 0), reverse=True)
    return preserved


def collect_cas_table(
    cid: str,
    name: str,
    full_name: str,
    category: str,
    index_url: str,
    cached: dict[str, dict],
) -> list[dict]:
    try:
        html = fetch_html(index_url)
    except Exception as exc:
        record_error(cid, index_url, exc)
        preserved = preserve_cached_council(cid, cached)
        print(
            f"[cabinet] {cid}: fetch failed ({exc}); preserved {len(preserved)} cached sessions",
            file=sys.stderr,
            flush=True,
        )
        return preserved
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
    if not meetings:
        preserved = preserve_cached_council(cid, cached)
        if preserved:
            record_error(cid, index_url, "0 sessions parsed")
            print(
                f"[cabinet] {cid}: 0 sessions parsed (page removed or changed); preserved {len(preserved)} cached sessions",
                flush=True,
            )
            return preserved
    print(f"[cabinet] {cid}: collected {len(meetings)} sessions", flush=True)
    return meetings


def parse_digital_agency_session(page_url: str, body: str) -> tuple[str | None, list[str], list[dict], str | None, str | None]:
    """デジタル庁の各回会議ページHTMLから (date_iso, agenda, docs, minutes_url, minutes_type) を抽出する。"""
    plain = normalize_text(re.sub(r"<script.*?</script>|<style.*?</style>|<[^>]+>", "\n", body, flags=re.S | re.I))
    date_iso = parse_japanese_date(plain)

    agenda: list[str] = []
    ag_m = re.search(
        r"<h[2-4][^>]*>\s*議事次第\s*</h[2-4]>(.*?)(?:<h[2-4]|</main>|$)",
        body,
        re.S | re.I,
    )
    if ag_m:
        raw_lines = re.sub(r"</?(?:li|ul|ol|p|br|div)[^>]*>", "\n", ag_m.group(1), flags=re.I)
        raw_lines = normalize_text(re.sub(r"<[^>]+>", "", raw_lines))
        for ln in raw_lines.splitlines():
            item = ln.strip()
            item = re.sub(r"^(?:[（\(]\s*\d+\s*[）\)]|\d+)\s*[\.．、]?\s*", "", item).strip()
            item = item.rstrip(":：").strip()
            if not item or item in ("開会", "閉会", "議事", "意見交換"):
                continue
            if 2 < len(item) < 140 and item not in agenda:
                agenda.append(item)

    docs: list[dict] = []
    seen_urls: set[str] = set()
    minutes_url: str | None = None
    minutes_type: str | None = None
    for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', body, re.S | re.I):
        full = urllib.parse.urljoin(page_url, href.strip())
        if full in seen_urls:
            continue
        seen_urls.add(full)
        lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
        size_m = re.search(r"[（\(]\s*(?:PDF(?:形式)?\s*[:：／/]\s*)?([0-9.,]+\s*[KMG]B)\s*[）\)]", lbl, re.I)
        size = size_m.group(1) if size_m else "PDF"
        title = re.sub(r"\s*[（\(]\s*PDF[^）\)]*[）\)]\s*", "", lbl, flags=re.I).strip()
        if not title:
            title = lbl or Path(urllib.parse.urlparse(full).path).name
        # デジタル庁の議事次第PDFに `_minutes.pdf` のファイル名が付くことがあるため、URLではなくリンク文言で議事録を判定する
        if ("議事録" in title or "議事要旨" in title) and "議事次第" not in title:
            if not minutes_url:
                minutes_url = full
                minutes_type = "議事録" if "議事録" in title else "議事要旨"
            continue
        docs.append({"title": title, "url": full, "size": size})

    return date_iso, agenda[:8], docs[:30], minutes_url, minutes_type


def collect_digital_ai_reform(cached: dict[str, dict]) -> list[dict]:
    cid = "ai-digital-kaikaku"
    index_url = "https://www.digital.go.jp/councils/ai_digital"
    try:
        html = fetch_html(index_url)
    except Exception as exc:
        record_error(cid, index_url, exc)
        preserved = preserve_cached_council(cid, cached)
        print(
            f"[cabinet] {cid}: fetch failed ({exc}); preserved {len(preserved)} cached sessions",
            file=sys.stderr,
            flush=True,
        )
        return preserved

    # 親ページ「決定事項等」セクションの最終決定版PDFを回次ごとに取得
    decisions_by_session: dict[int, list[dict]] = {}
    dec_m = re.search(
        r"<h[2-4][^>]*>\s*決定事項等\s*</h[2-4]>(.*?)(?:<h[2-4]|</main>|$)",
        html,
        re.S | re.I,
    )
    if dec_m:
        for hdr_raw, sub_ul in re.findall(
            r"<li[^>]*>(.*?)<ul[^>]*>(.*?)</ul>\s*</li>",
            dec_m.group(1),
            re.S | re.I,
        ):
            hdr_txt = normalize_text(re.sub(r"<[^>]+>", " ", hdr_raw))
            s_m = re.search(r"第\s*(\d+)\s*回", hdr_txt)
            if not s_m:
                continue
            s_num = int(s_m.group(1))
            dec_docs: list[dict] = []
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', sub_ul, re.S | re.I):
                full = urllib.parse.urljoin(index_url, href.strip())
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                size_m = re.search(r"[（\(]\s*(?:PDF(?:形式)?\s*[:：／/]\s*)?([0-9.,]+\s*[KMG]B)\s*[）\)]", lbl, re.I)
                size = size_m.group(1) if size_m else "PDF"
                title = re.sub(r"\s*[（\(]\s*PDF[^）\)]*[）\)]\s*", "", lbl, flags=re.I).strip()
                dec_docs.append({"title": f"【決定事項】{title}", "url": full, "size": size})
            if dec_docs:
                decisions_by_session[s_num] = dec_docs

    # 「開催状況」セクションから各回ページリンクを抽出
    status_m = re.search(
        r"<h[2-4][^>]*>\s*開催状況\s*</h[2-4]>(.*?)(?:<h[2-4]|</main>|$)",
        html,
        re.S | re.I,
    )
    scan_html = status_m.group(1) if status_m else html

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', scan_html, re.S | re.I):
        if "/councils/ai_digital/" not in href:
            continue
        lbl = normalize_text(re.sub(r"<[^>]+>", " ", lbl_raw))
        m_num = re.search(r"第\s*(\d+)\s*回", lbl)
        if not m_num:
            continue
        session_num = int(m_num.group(1))
        mid = f"{cid}-{session_num}"
        if mid in seen_ids:
            continue
        seen_ids.add(mid)

        session_url = urllib.parse.urljoin(index_url, href.strip())
        date_iso = parse_japanese_date(lbl)
        agenda: list[str] = []
        docs: list[dict] = []
        minutes_url: str | None = None
        minutes_type: str | None = None

        try:
            session_html = fetch_html(session_url, timeout=18)
            p_date, agenda, docs, minutes_url, minutes_type = parse_digital_agency_session(session_url, session_html)
            if not date_iso and p_date:
                date_iso = p_date
            time.sleep(0.1)
        except Exception as exc:
            prev = cached.get(mid)
            if prev:
                date_iso = date_iso or prev.get("date")
                agenda = prev.get("agenda", [])
                docs = prev.get("documents", [])
                minutes_url = prev.get("minutesUrl")
                minutes_type = prev.get("minutesType")
            print(f"  [warn] {mid} fetch failed: {exc}", file=sys.stderr)

        if not date_iso:
            continue

        # 決定事項PDFを先頭へ重複なく付与
        dec_docs = decisions_by_session.get(session_num, [])
        if dec_docs:
            existing_urls = {d["url"] for d in docs}
            prepend = [d for d in dec_docs if d["url"] not in existing_urls]
            docs = prepend + docs

        meetings.append(
            {
                "id": mid,
                "councilId": cid,
                "councilName": "デジタル庁 AI・デジタル改革推進会議",
                "councilFullName": "デジタル庁 AI・デジタル改革推進会議",
                "councilCategory": "デジタル庁・AX／教育DX",
                "sessionNumber": session_num,
                "heading": f"AI・デジタル改革推進会議 第{session_num}回（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs[:30],
                "sourceIndexUrl": index_url,
                "sourceArchive": None,
                "noticeUrl": None,
                "materialsUrl": session_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type,
                "minutesStatus": "published" if minutes_url else "pending",
            }
        )

    if not meetings:
        preserved = preserve_cached_council(cid, cached)
        if preserved:
            record_error(cid, index_url, "0 sessions parsed")
            print(
                f"[cabinet] {cid}: 0 sessions parsed; preserved {len(preserved)} cached sessions",
                flush=True,
            )
            return preserved

    print(f"[cabinet] {cid}: collected {len(meetings)} sessions", flush=True)
    return meetings


def collect_mof_fiscal(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www.mof.go.jp/about_mof/councils/fiscal_system_council/sub-of_fiscal_system/proceedings/index.html"
    live_html = fetch_html(index_url)
    sources_to_scan: list[tuple[str, str, bool]] = [(index_url, live_html, False)]

    warp_m = re.search(r"""href=["'](https?://warp\.ndl\.go\.jp[^"']+proceedings/index\.html)["']""", live_html, re.I)
    if warp_m:
        try:
            inner_u, warp_html = fetch_html_with_warp(warp_m.group(1))
            sources_to_scan.append((inner_u, warp_html, True))
        except Exception as exc:
            record_error("zaisei-shingi", "warp", exc, auxiliary=True)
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


# ---------------------------------------------------------------------------
# 6. 内閣府 規制改革推進会議（全WG一覧から大学・高等教育関連回を行単位フィルタ）
# ---------------------------------------------------------------------------
KISEI_UNIV_KEYWORDS = (
    "大学",
    "高等教育",
    "学校法人",
    "大学院",
    "博士",
    "設置基準",
    "私学",
    "産学連携",
    "入学金",
    "教員養成",
    "教育課程",
    "文部科学省",
)


def collect_kisei_kaikaku(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www8.cao.go.jp/kisei-kaikaku/kisei/meeting/meeting.html"
    try:
        html = fetch_html(index_url, timeout=25)
    except Exception as exc:
        record_error("kisei-kaikaku", index_url, exc)
        print(f"  [warn] kisei-kaikaku fetch failed: {exc}", file=sys.stderr)
        return []

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I)

    for tr in rows:
        tds = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S | re.I)
        if len(tds) < 3:
            continue
        col0 = normalize_text(re.sub(r"<[^>]+>", " ", tds[0]))
        col1 = normalize_text(re.sub(r"<[^>]+>", " ", tds[1]))
        date_iso = parse_japanese_date(col1) or parse_japanese_date(col0)
        if not date_iso:
            continue
        agenda_cell = tds[2] if parse_japanese_date(col1) else tds[1]
        minutes_cell = tds[3] if (parse_japanese_date(col1) and len(tds) >= 4) else (tds[2] if len(tds) >= 3 else "")
        col1_txt = normalize_text(re.sub(r"<br\s*/?>|</li>", "\n", agenda_cell, flags=re.I))
        col1_txt = normalize_text(re.sub(r"<[^>]+>", "", col1_txt))
        if not any(k in col1_txt for k in KISEI_UNIV_KEYWORDS):
            continue

        materials_url = None
        for href, _ in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', agenda_cell, re.S | re.I):
            materials_url = urllib.parse.urljoin(index_url, href.strip())
            break
        minutes_url = None
        minutes_type = None
        if minutes_cell:
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', minutes_cell, re.S | re.I):
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                full = urllib.parse.urljoin(index_url, href.strip())
                if "議事録" in lbl or href.lower().endswith(".pdf"):
                    minutes_url = full
                    minutes_type = "議事録"
                    break
                if "議事要旨" in lbl or "概要" in lbl:
                    minutes_url = full
                    minutes_type = "議事要旨"

        slug_hint = ""
        if materials_url:
            m_slug = re.search(r"/([^/]+)/[^/]+\.html?$", materials_url)
            if m_slug:
                slug_hint = re.sub(r"[^a-zA-Z0-9]+", "", m_slug.group(1))[:16]
        mid = f"kisei-kaikaku-{date_iso.replace('-', '')}"
        if slug_hint:
            mid = f"{mid}-{slug_hint}"
        if mid in seen_ids:
            mid = f"{mid}-{len(meetings) + 1}"
        seen_ids.add(mid)

        m_num = re.search(r"第\s*(\d+)\s*回", col0)
        session_num = int(m_num.group(1)) if m_num else len(meetings) + 1
        agenda = [
            re.sub(r"^[\s・\-●○資料]+", "", ln).strip()
            for ln in col1_txt.splitlines()
            if ln.strip() and ln.strip() != "資料"
        ]

        prev = cached.get(mid)
        if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
            docs = prev["documents"]
        elif materials_url:
            _, docs = parse_pdfs_and_agenda(materials_url)
            time.sleep(0.1)
        else:
            docs = []

        meetings.append(
            {
                "id": mid,
                "councilId": "kisei-kaikaku",
                "councilName": "内閣府 規制改革推進会議",
                "councilFullName": "内閣府 規制改革推進会議（大学・高等教育関連回）",
                "councilCategory": "内閣府・規制改革",
                "sessionNumber": session_num,
                "heading": f"規制改革推進会議 第{session_num}回（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs,
                "sourceIndexUrl": index_url,
                "noticeUrl": None,
                "materialsUrl": materials_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type,
                "minutesStatus": "published" if minutes_url else ("materials_only" if date_iso < "2024-01-01" else "pending"),
            }
        )

    print(f"[cabinet] kisei-kaikaku: collected {len(meetings)} sessions (大学・高等教育関連回)", flush=True)
    return meetings


# ---------------------------------------------------------------------------
# 7. 内閣官房 地域未来戦略本部事務局 地方大学・産業創生法有識者会議
# ---------------------------------------------------------------------------
def collect_chiiki_daigakuhou(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www.chisou.go.jp/sousei/meeting/index.html"
    try:
        html = fetch_html(index_url, timeout=25)
    except Exception as exc:
        record_error("chiiki-daigakuhou", index_url, exc)
        print(f"  [warn] chiiki-daigakuhou fetch failed: {exc}", file=sys.stderr)
        return []

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    for li in re.findall(r"<li[^>]*>(.*?)</li>", html, re.S | re.I):
        if "chiiki_daigakuhou" not in li:
            continue
        txt = normalize_text(re.sub(r"<[^>]+>", " ", li))
        date_iso = parse_japanese_date(txt)
        if not date_iso:
            continue
        m_num = re.search(r"第\s*(\d+)\s*回", txt)
        session_num = int(m_num.group(1)) if m_num else len(meetings) + 1

        materials_url = None
        minutes_url = None
        minutes_type = None
        for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', li, re.S | re.I):
            lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
            full = urllib.parse.urljoin(index_url, href.strip())
            if "議事録" in lbl:
                minutes_url = full
                minutes_type = "議事録"
            elif "議事要旨" in lbl and not minutes_url:
                minutes_url = full
                minutes_type = "議事要旨"
            elif not materials_url:
                materials_url = full

        mid = f"chiiki-daigakuhou-{date_iso.replace('-', '')}-{session_num}"
        if mid in seen_ids:
            continue
        seen_ids.add(mid)

        prev = cached.get(mid)
        if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
            agenda = prev.get("agenda", [])
            docs = prev["documents"]
        elif materials_url:
            agenda, docs = parse_pdfs_and_agenda(materials_url)
            time.sleep(0.1)
        else:
            agenda, docs = [], []

        meetings.append(
            {
                "id": mid,
                "councilId": "chiiki-daigakuhou",
                "councilName": "内閣官房 地方大学・産業創生法有識者会議",
                "councilFullName": "内閣官房 地域未来戦略本部事務局 地方大学・産業創生法の施行状況検討等に係る有識者会議",
                "councilCategory": "内閣官房・地方創生",
                "sessionNumber": session_num,
                "heading": f"地方大学・産業創生法有識者会議 第{session_num}回（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs,
                "sourceIndexUrl": index_url,
                "noticeUrl": None,
                "materialsUrl": materials_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type,
                "minutesStatus": "published" if minutes_url else ("materials_only" if date_iso < "2024-01-01" else "pending"),
            }
        )

    print(f"[cabinet] chiiki-daigakuhou: collected {len(meetings)} sessions", flush=True)
    return meetings


# ---------------------------------------------------------------------------
# 8. 内閣府 経済財政諮問会議（大学・高等教育・骨太方針関連回）
# ---------------------------------------------------------------------------
SHIMON_UNIV_KEYWORDS = (
    "大学",
    "高等教育",
    "人への投資",
    "人材育成",
    "科学技術",
    "イノベーション",
    "基本方針",
    "骨太",
    "文部科学",
    "教育",
    "リスキリング",
)


def collect_keizai_shimon(cached: dict[str, dict]) -> list[dict]:
    cur_year = datetime.now(JST).year
    years = [cur_year, cur_year - 1]
    meetings: list[dict] = []
    seen_ids: set[str] = set()

    for yr in years:
        index_url = f"https://www5.cao.go.jp/keizai-shimon/kaigi/minutes/{yr}/index.html"
        try:
            html = fetch_html(index_url, timeout=20)
        except Exception as exc:
            record_error("keizai-shimon", index_url, exc)
            continue

        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
            tds = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S | re.I)
            if len(tds) < 2:
                continue
            col0 = normalize_text(re.sub(r"<[^>]+>", " ", tds[0]))
            date_iso = parse_japanese_date(col0)
            if not date_iso:
                continue
            col1_txt = normalize_text(re.sub(r"<br\s*/?>|</li>", "\n", tds[1], flags=re.I))
            col1_txt = normalize_text(re.sub(r"<[^>]+>", "", col1_txt))
            if not any(k in col1_txt for k in SHIMON_UNIV_KEYWORDS):
                continue

            m_num = re.search(r"第\s*(\d+)\s*回", col0)
            session_num = int(m_num.group(1)) if m_num else len(meetings) + 1
            mid = f"keizai-shimon-{date_iso.replace('-', '')}"
            if mid in seen_ids:
                continue
            seen_ids.add(mid)

            materials_url = None
            for href, _ in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[1], re.S | re.I):
                materials_url = urllib.parse.urljoin(index_url, href.strip())
                break
            minutes_url = None
            minutes_type = None
            if len(tds) >= 4:
                for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[3], re.S | re.I):
                    lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                    full = urllib.parse.urljoin(index_url, href.strip())
                    if "議事録" in lbl:
                        minutes_url = full
                        minutes_type = "議事録"
                        break
                    if "議事要旨" in lbl or href.lower().endswith(".pdf"):
                        minutes_url = full
                        minutes_type = "議事要旨"

            agenda = [
                re.sub(r"^[\s・\-●○]+", "", ln).strip()
                for ln in col1_txt.splitlines()
                if ln.strip() and ln.strip() != "会議資料"
            ]

            prev = cached.get(mid)
            if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
                docs = prev["documents"]
            elif materials_url:
                _, docs = parse_pdfs_and_agenda(materials_url)
                time.sleep(0.1)
            else:
                docs = []

            meetings.append(
                {
                    "id": mid,
                    "councilId": "keizai-shimon",
                    "councilName": "内閣府 経済財政諮問会議",
                    "councilFullName": "内閣府 経済財政諮問会議（大学・高等教育関連回）",
                    "councilCategory": "内閣府・骨太方針",
                    "sessionNumber": session_num,
                    "heading": f"経済財政諮問会議 第{session_num}回（{date_iso}）",
                    "date": date_iso,
                    "agenda": agenda,
                    "documents": docs,
                    "sourceIndexUrl": index_url,
                    "noticeUrl": None,
                    "materialsUrl": materials_url,
                    "minutesUrl": minutes_url,
                    "minutesType": minutes_type,
                    "minutesStatus": "published" if minutes_url else "pending",
                }
            )

    print(f"[cabinet] keizai-shimon: collected {len(meetings)} sessions (大学・骨太関連回)", flush=True)
    return meetings


# ---------------------------------------------------------------------------
# 9. 内閣府 経済財政諮問会議 経済社会の活力WG（wg7・全件収録）
# ---------------------------------------------------------------------------
def collect_keizai_shimon_wg7(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www5.cao.go.jp/keizai-shimon/kaigi/special/reform/wg7/index.html"
    try:
        html = fetch_html(index_url, timeout=20)
    except Exception as exc:
        record_error("keizai-shimon-wg7", index_url, exc)
        print(f"  [warn] keizai-shimon-wg7 fetch failed: {exc}", file=sys.stderr)
        return []

    meetings: list[dict] = []
    seen_ids: set[str] = set()
    blocks = re.split(r"(?=<h3[^>]*>)", html, flags=re.I)
    for blk in blocks:
        m_h3 = re.search(r"<h3[^>]*>(.*?)</h3>", blk, re.S | re.I)
        if not m_h3:
            continue
        h3_txt = normalize_text(re.sub(r"<[^>]+>", "", m_h3.group(1)))
        m_num = re.search(r"第\s*(\d+)\s*回", h3_txt)
        if not m_num:
            continue
        session_num = int(m_num.group(1))
        date_iso = parse_japanese_date(normalize_text(re.sub(r"<[^>]+>", " ", blk[:500])))
        if not date_iso:
            continue

        mid = f"keizai-shimon-wg7-{session_num}"
        if mid in seen_ids:
            continue
        seen_ids.add(mid)

        agenda = [
            normalize_text(re.sub(r"<[^>]+>", " ", li))
            for ol in re.findall(r"<ol[^>]*>(.*?)</ol>", blk, re.S | re.I)
            for li in re.findall(r"<li[^>]*>(.*?)</li>", ol, re.S | re.I)
            if normalize_text(re.sub(r"<[^>]+>", " ", li))
        ]
        materials_url = None
        minutes_url = None
        minutes_type = None
        for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', blk, re.S | re.I):
            lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
            full = urllib.parse.urljoin(index_url, href.strip())
            if "資料" in lbl and not materials_url:
                materials_url = full
            elif "議事録" in lbl:
                minutes_url = full
                minutes_type = "議事録"
            elif "議事要旨" in lbl and not minutes_url:
                minutes_url = full
                minutes_type = "議事要旨"

        prev = cached.get(mid)
        if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
            docs = prev["documents"]
        elif materials_url:
            _, docs = parse_pdfs_and_agenda(materials_url)
            time.sleep(0.1)
        else:
            docs = []

        meetings.append(
            {
                "id": mid,
                "councilId": "keizai-shimon-wg7",
                "councilName": "内閣府 経済社会の活力WG",
                "councilFullName": "内閣府 経済財政諮問会議 経済・財政一体改革推進委員会 経済社会の活力ワーキング・グループ",
                "councilCategory": "内閣府・歳出改革",
                "sessionNumber": session_num,
                "heading": f"経済社会の活力WG 第{session_num}回（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs,
                "sourceIndexUrl": index_url,
                "noticeUrl": None,
                "materialsUrl": materials_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type,
                "minutesStatus": "published" if minutes_url else ("materials_only" if date_iso < "2024-01-01" else "pending"),
            }
        )

    print(f"[cabinet] keizai-shimon-wg7: collected {len(meetings)} sessions", flush=True)
    return meetings


# ---------------------------------------------------------------------------
# 10. 内閣府 CSTI 有識者議員会合（大学・研究力・EPOCH関連回）
# ---------------------------------------------------------------------------
CSTI_YU_KEYWORDS = (
    "大学",
    "EPOCH",
    "先端研究基盤",
    "研究大学",
    "地域中核",
    "科学技術人材",
    "博士",
    "研究力",
    "卓越",
    "AI for Science",
    "研究セキュリティ",
    "文部科学",
)


def collect_csti_yusikisha(cached: dict[str, dict]) -> list[dict]:
    cur_year = datetime.now(JST).year
    years = [cur_year, cur_year - 1]
    meetings: list[dict] = []
    seen_ids: set[str] = set()

    for yr in years:
        index_url = f"https://www8.cao.go.jp/cstp/gaiyo/yusikisha/index{yr}.html"
        try:
            html = fetch_html(index_url, timeout=20)
        except Exception as exc:
            record_error("csti-yusikisha", index_url, exc)
            continue

        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
            tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)
            if len(tds) < 3:
                continue
            date_iso = parse_japanese_date(normalize_text(re.sub(r"<[^>]+>", " ", tds[0])))
            if not date_iso:
                continue
            agenda_txt = normalize_text(re.sub(r"<br\s*/?>", "\n", tds[1], flags=re.I))
            agenda_txt = normalize_text(re.sub(r"<[^>]+>", "", agenda_txt))
            if not any(k in agenda_txt for k in CSTI_YU_KEYWORDS):
                continue

            mid = f"csti-yusikisha-{date_iso.replace('-', '')}"
            if mid in seen_ids:
                continue
            seen_ids.add(mid)

            materials_url = None
            for href, _ in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[2], re.S | re.I):
                materials_url = urllib.parse.urljoin(index_url, href.strip())
                break
            minutes_url = None
            minutes_type = None
            if len(tds) >= 4:
                for href, _ in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[3], re.S | re.I):
                    minutes_url = urllib.parse.urljoin(index_url, href.strip())
                    minutes_type = "議事概要"
                    break

            agenda = [ln.strip() for ln in agenda_txt.splitlines() if ln.strip()]
            prev = cached.get(mid)
            if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
                docs = prev["documents"]
            elif materials_url:
                _, docs = parse_pdfs_and_agenda(materials_url)
                time.sleep(0.1)
            else:
                docs = []

            meetings.append(
                {
                    "id": mid,
                    "councilId": "csti-yusikisha",
                    "councilName": "内閣府 CSTI 有識者議員会合",
                    "councilFullName": "内閣府 総合科学技術・イノベーション会議 有識者議員会合（大学・研究力関連回）",
                    "councilCategory": "内閣府・科学技術",
                    "sessionNumber": len(meetings) + 1,
                    "heading": f"CSTI 有識者議員会合（{date_iso}）",
                    "date": date_iso,
                    "agenda": agenda,
                    "documents": docs,
                    "sourceIndexUrl": index_url,
                    "noticeUrl": None,
                    "materialsUrl": materials_url,
                    "minutesUrl": minutes_url,
                    "minutesType": minutes_type,
                    "minutesStatus": "published" if minutes_url else "pending",
                }
            )

    print(f"[cabinet] csti-yusikisha: collected {len(meetings)} sessions (大学・研究力関連回)", flush=True)
    return meetings


# ---------------------------------------------------------------------------
# 11. 内閣官房 日本成長戦略会議（大学・人材育成・実行計画関連回）
# ---------------------------------------------------------------------------
SEICHO_UNIV_KEYWORDS = (
    "大学",
    "高等教育",
    "人材育成",
    "人材",
    "研究",
    "AI",
    "実行計画",
    "成長戦略",
    "文部科学",
)


def collect_nippon_seicho(cached: dict[str, dict]) -> list[dict]:
    index_url = "https://www.cas.go.jp/jp/seisaku/nipponseichosenryaku/index.html"
    try:
        html = fetch_html(index_url, timeout=20)
    except Exception as exc:
        record_error("nippon-seicho", index_url, exc)
        print(f"  [warn] nippon-seicho fetch failed: {exc}", file=sys.stderr)
        return []

    filtered: list[dict] = []
    seen_ids: set[str] = set()
    total_rows = 0
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
        tds = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S | re.I)
        if len(tds) < 3:
            continue
        col0 = normalize_text(re.sub(r"<[^>]+>", " ", tds[0]))
        m_num = re.search(r"第\s*(\d+)\s*回", col0)
        date_iso = parse_japanese_date(normalize_text(re.sub(r"<[^>]+>", " ", tds[1])))
        if not m_num or not date_iso:
            continue
        session_num = int(m_num.group(1))

        materials_url = None
        for href, _ in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', tds[2], re.S | re.I):
            materials_url = urllib.parse.urljoin(index_url, href.strip())
            break
        if not materials_url or "/honbu/" in materials_url:
            continue
        total_rows += 1

        minutes_url = None
        minutes_type = None
        for cell in tds[3:]:
            for href, lbl_raw in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', cell, re.S | re.I):
                lbl = normalize_text(re.sub(r"<[^>]+>", "", lbl_raw))
                full = urllib.parse.urljoin(index_url, href.strip())
                if "議事録" in lbl:
                    minutes_url = full
                    minutes_type = "議事録"
                    break
                if "議事要旨" in lbl and not minutes_url:
                    minutes_url = full
                    minutes_type = "議事要旨"

        mid = f"nippon-seicho-{session_num}"
        if mid in seen_ids:
            continue
        seen_ids.add(mid)

        prev = cached.get(mid)
        if prev and prev.get("materialsUrl") == materials_url and prev.get("documents"):
            agenda = prev.get("agenda", [])
            docs = prev["documents"]
        else:
            agenda, docs = parse_pdfs_and_agenda(materials_url)
            time.sleep(0.1)

        haystack = " ".join(agenda) + " " + " ".join(d.get("title", "") for d in docs)
        if not any(k in haystack for k in SEICHO_UNIV_KEYWORDS):
            continue

        filtered.append(
            {
                "id": mid,
                "councilId": "nippon-seicho",
                "councilName": "内閣官房 日本成長戦略会議",
                "councilFullName": "内閣官房 日本成長戦略会議（大学・人材育成関連回）",
                "councilCategory": "内閣官房・成長戦略",
                "sessionNumber": session_num,
                "heading": f"日本成長戦略会議 第{session_num}回（{date_iso}）",
                "date": date_iso,
                "agenda": agenda,
                "documents": docs,
                "sourceIndexUrl": index_url,
                "noticeUrl": None,
                "materialsUrl": materials_url,
                "minutesUrl": minutes_url,
                "minutesType": minutes_type,
                "minutesStatus": "published" if minutes_url else "pending",
            }
        )

    print(f"[cabinet] nippon-seicho: filtered {len(filtered)}/{total_rows} sessions (大学・人材育成関連回)", flush=True)
    return filtered


def main() -> None:
    cached: dict[str, dict] = {}
    if OUT_PATH.exists():
        try:
            old = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            cached = {m["id"]: m for m in old.get("meetings", [])}
        except Exception:
            pass

    collect_errors.clear()
    all_meetings: list[dict] = []

    def collect_one(cid, collector, *args):
        previous = preserve_cached_council(cid, cached)
        start = len(collect_errors)
        try:
            rows = collector(*args, cached)
        except Exception as exc:
            record_error(cid, "index", exc)
            rows = []
        failures = collect_errors[start:]
        if previous and not rows and not any(not e.get("auxiliary") for e in failures):
            record_error(cid, "index", "0 sessions parsed")
            failures = collect_errors[start:]
        if failures:
            warp_only = all(e.get("auxiliary") for e in failures)
            ids = {m["id"] for m in rows}
            dates = {m["date"] for m in rows if m.get("date")}
            rows.extend(m for m in previous if m["id"] not in ids and m.get("date") not in dates
                        and (not warp_only or m.get("sourceArchive") == "ndl-warp"))
            if warp_only:
                for number, meeting in enumerate(sorted(rows, key=lambda m: m["date"]), 1):
                    meeting["sessionNumber"] = number
        all_meetings.extend(rows)

    collect_one("csti-plenary", collect_csti)
    collect_one(
        "kyouiku-mirai", collect_cas_table, "kyouiku-mirai",
        "内閣官房 教育未来創造会議",
        "内閣官房 教育未来創造会議",
        "内閣官房・高等教育戦略",
        "https://www.cas.go.jp/jp/seisaku/kyouikumirai/kaisai.html",
    )
    collect_one("ai-digital-kaikaku", collect_digital_ai_reform)
    collect_one(
        "digital-gyozai", collect_cas_table, "digital-gyozai",
        "内閣官房 デジタル行財政改革会議",
        "内閣官房 デジタル行財政改革会議",
        "内閣官房・教育DX",
        "https://www.cas.go.jp/jp/seisaku/digital_gyozaikaikaku/index.html",
    )
    collect_one("zaisei-shingi", collect_mof_fiscal)
    collect_one("kisei-kaikaku", collect_kisei_kaikaku)
    collect_one("chiiki-daigakuhou", collect_chiiki_daigakuhou)
    collect_one("keizai-shimon", collect_keizai_shimon)
    collect_one("keizai-shimon-wg7", collect_keizai_shimon_wg7)
    collect_one("csti-yusikisha", collect_csti_yusikisha)
    collect_one("nippon-seicho", collect_nippon_seicho)

    all_meetings.sort(key=lambda x: (x.get("date") or "", x.get("sessionNumber") or 0), reverse=True)
    dates = sorted([m["date"] for m in all_meetings if m.get("date")])
    payload = {
        "collectedAt": datetime.now(JST).isoformat(timespec="seconds"),
        "source": "cabinet-cao-cas-digital-mof",
        "count": len(all_meetings),
        "span": f"{dates[0]}..{dates[-1]}" if dates else "",
        "meetings": all_meetings,
        "collectErrors": collect_errors,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[cabinet] Saved {OUT_PATH} ({len(all_meetings)} sessions, span={payload['span']})")


if __name__ == "__main__":
    main()
