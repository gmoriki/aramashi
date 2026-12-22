#!/usr/bin/env python3
"""
ルート1（制度化・介入窓）の疎結合データコレクター。
いまの「あらまし」の審議会データ（meetings_raw.json / dataset.json）や画面UIには
一切干渉せず、独立した data/raw/regulatory_raw.json のみを生成・日次蓄積する。

収集対象（いずれも認証不要・公共データ利用規約第1.0版／政府標準利用規約第2.0版準拠の公式ソース）:
  1. e-Gov パブリック・コメント RSS
     - 意見募集中: https://public-comment.e-gov.go.jp/rss/pcm_list.xml
     - 結果公示  : https://public-comment.e-gov.go.jp/rss/pcm_result.xml
     ※ RSSは直近数日分のみ配信されるため、既存の regulatory_raw.json へ重複排除して日次蓄積する。
  2. e-Gov 法令API v2（https://laws.e-gov.go.jp/api/2/）
     - 大学運営に直結する主要8法令の改正履歴・施行日・改正省令名・公式URLを取得する。
"""

from __future__ import annotations

import json
import re
import sys
import time
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from pathlib import Path

import source_guard as sg

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "raw" / "regulatory_raw.json"

JST = timezone(timedelta(hours=9))
USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"

EGOV_PCM_FEEDS = {
    "open": "https://public-comment.e-gov.go.jp/rss/pcm_list.xml",
    "result": "https://public-comment.e-gov.go.jp/rss/pcm_result.xml",
}

# 高等教育・大学関連パブコメ抽出用キーワード（初等中等・文化庁・スポーツ庁案件の誤混入を防ぐ）
HIGHER_ED_KEYWORDS = (
    "大学",
    "短期大学",
    "高等専門学校",
    "高専",
    "大学院",
    "学校教育法施行規則",
    "私立学校",
    "学位",
    "認証評価",
    "設置基準",
    "科学研究費",
    "科研費",
    "教職課程",
    "教育職員免許",
    "教員養成",
    "大学病院",
    "学術",
    "高等教育",
    "修学支援",
    "学生支援",
    "奨学金",
    "日本学生支援機構",
)

WATCHED_LAWS = [
    {
        "lawId": "331M50000080028",
        "title": "大学設置基準",
        "category": "設置基準",
        "themes": ["quality-assurance", "chi-no-sowa"],
    },
    {
        "lawId": "349M50000080028",
        "title": "大学院設置基準",
        "category": "設置基準",
        "themes": ["graduate-kosen", "quality-assurance"],
    },
    {
        "lawId": "350M50000080021",
        "title": "短期大学設置基準",
        "category": "設置基準",
        "themes": ["quality-assurance"],
    },
    {
        "lawId": "336M50000080023",
        "title": "高等専門学校設置基準",
        "category": "設置基準",
        "themes": ["graduate-kosen"],
    },
    {
        "lawId": "322M40000080011",
        "title": "学校教育法施行規則",
        "category": "施行規則",
        "themes": ["quality-assurance", "faculty-staff-sd"],
    },
    {
        "lawId": "325M50000080012",
        "title": "私立学校法施行規則",
        "category": "施行規則",
        "themes": ["university-finance"],
    },
    {
        "lawId": "501M60000080006",
        "title": "大学等における修学の支援に関する法律施行規則",
        "category": "学生支援",
        "themes": ["university-finance", "chi-no-sowa"],
    },
    {
        "lawId": "416M60000080023",
        "title": "独立行政法人日本学生支援機構に関する省令",
        "category": "学生支援",
        "themes": ["university-finance"],
    },
]

THEME_MATCH_RULES: dict[str, tuple[str, ...]] = {
    "quality-assurance": ("認証評価", "設置基準", "質保証", "自己点検", "学位", "学校教育法施行規則"),
    "university-finance": ("私立学校", "国立大学法人", "運営費交付金", "修学支援", "学生支援", "奨学金", "日本学生支援機構", "大学病院"),
    "chi-no-sowa": ("大学設置", "規模", "特例", "高等教育", "教育振興"),
    "ax-generative-ai": ("生成AI", "デジタル", "AI", "情報活用", "DX"),
    "graduate-kosen": ("大学院", "博士", "高等専門学校", "高専", "科研費", "科学研究費", "学術"),
    "faculty-staff-sd": ("教職", "教育職員免許", "教員養成", "教師"),
}


def norm(s: str) -> str:
    return unicodedata.normalize("NFKC", s or "").strip()


def fetch_text(url: str, timeout: int = 20) -> str:
    headers = {"User-Agent": USER_AGENT}
    with sg.open_official(url, headers, timeout=timeout) as resp:
        return sg.read_response(resp).decode("utf-8", errors="replace")


def infer_themes(text: str, fallback: list[str] | None = None) -> list[str]:
    t = norm(text)
    matched = [slug for slug, kws in THEME_MATCH_RULES.items() if any(kw in t for kw in kws)]
    if matched:
        return matched[:2]
    return list(fallback or [])


def extract_pcm_id(url: str) -> str:
    """e-Gov パブコメURLから案件ID（idクエリまたは末尾数字）を抽出する。"""
    parsed = urllib.parse.urlparse(url or "")
    qs = urllib.parse.parse_qs(parsed.query)
    if qs.get("id"):
        return qs["id"][0].strip()
    m = re.search(r"(\d{6,})", url or "")
    return m.group(1) if m else (url or "").strip()


def parse_deadline_iso(desc: str) -> str | None:
    """RSS description の '受付締切日時:YYYY/MM/DD HH:MM' 等を ISO8601 (JST) へ構造化する。"""
    m = re.search(r"受付締切日時\s*[:：]\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?", desc or "")
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    hh = int(m.group(4)) if m.group(4) else 23
    mm = int(m.group(5)) if m.group(5) else 59
    try:
        return datetime(y, mo, d, hh, mm, tzinfo=JST).isoformat(timespec="seconds")
    except ValueError:
        return None


def is_deadline_passed(deadline_iso: str | None, now: datetime) -> bool:
    if not deadline_iso:
        return False
    try:
        dt = datetime.fromisoformat(deadline_iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=JST)
        return now > dt
    except ValueError:
        return False


def collect_public_comments(existing_items: list[dict]) -> tuple[list[dict], dict]:
    now_dt = datetime.now(JST)
    now_iso = now_dt.isoformat(timespec="seconds")
    # 既存項目も案件IDで統合しつつ、現行の高等教育フィルタで再評価して誤混入を除去する
    by_case: dict[str, dict] = {}
    refused = 0
    pruned_count = 0
    for it in existing_items:
        url = sg.official_url(it.get("url"))
        if not url:
            refused += 1
            continue
        haystack = f"{norm(it.get('title', ''))} {norm(it.get('description', ''))} {norm(it.get('creator', ''))}"
        matched_kws = [kw for kw in HIGHER_ED_KEYWORDS if kw in haystack]
        if not matched_kws:
            pruned_count += 1
            continue
        case_id = it.get("caseId") or extract_pcm_id(url)
        item_copy = dict(it, url=url)
        item_copy["caseId"] = case_id
        item_copy["matchedKeywords"] = matched_kws
        item_copy["themes"] = infer_themes(haystack)
        if not item_copy.get("deadlineAt"):
            item_copy["deadlineAt"] = parse_deadline_iso(item_copy.get("description", ""))
        by_case[case_id] = item_copy

    meta = {
        "refusedLinks": refused,
        "openFeedCount": 0,
        "resultFeedCount": 0,
        "newMatched": 0,
        "prunedByFilter": pruned_count,
        "errors": [],
    }

    ns = {
        "rss": "http://purl.org/rss/1.0/",
        "dc": "http://purl.org/dc/elements/1.1/",
    }

    seen_in_open: set[str] = set()
    open_feed_ok = False

    for status_key, feed_url in EGOV_PCM_FEEDS.items():
        try:
            xml_text = fetch_text(feed_url)
            root = ET.fromstring(xml_text)
            items = root.findall("rss:item", ns)
            meta[f"{status_key}FeedCount"] = len(items)
            if status_key == "open":
                open_feed_ok = True
        except Exception as exc:
            msg = f"{status_key} RSS fetch failed: {exc}"
            print(f"  [warn] {msg}", file=sys.stderr)
            meta["errors"].append(msg)
            continue

        for it in items:
            title = norm(it.findtext("rss:title", "", ns))
            link = sg.official_url(it.findtext("rss:link", "", ns))
            if not link:
                meta["refusedLinks"] += 1
                continue
            desc = norm(it.findtext("rss:description", "", ns))
            dc_date = (it.findtext("dc:date", "", ns) or "").strip()
            creator = norm(it.findtext("dc:creator", "", ns))
            if not title:
                continue

            haystack = f"{title} {desc} {creator}"
            matched_kws = [kw for kw in HIGHER_ED_KEYWORDS if kw in haystack]
            if not matched_kws:
                continue

            case_id = extract_pcm_id(link)
            if status_key == "open":
                seen_in_open.add(case_id)

            prev = by_case.get(case_id)
            if prev is None:
                meta["newMatched"] += 1

            deadline_iso = parse_deadline_iso(desc) or (prev.get("deadlineAt") if prev else None)
            effective_status = status_key
            if status_key == "open" and is_deadline_passed(deadline_iso, now_dt):
                effective_status = "closed"

            by_case[case_id] = {
                "caseId": case_id,
                "url": link,
                "title": title,
                "description": desc,
                "creator": creator,
                "status": effective_status,  # "open" | "closed" | "result" | "status_unconfirmed"
                "deadlineAt": deadline_iso,
                "publishedAt": dc_date,
                "firstSeenAt": prev.get("firstSeenAt", now_iso) if prev else now_iso,
                "lastSeenAt": now_iso,
                "matchedKeywords": matched_kws,
                "themes": infer_themes(haystack),
            }

    # 既存 open / status_unconfirmed 項目の鮮度・締切を再判定し、終了案件が「募集中」や未確認のまま残るのを防ぐ
    for case_id, item in by_case.items():
        if item.get("status") in ("open", "status_unconfirmed"):
            if is_deadline_passed(item.get("deadlineAt"), now_dt):
                item["status"] = "closed"
            elif item.get("status") == "open" and open_feed_ok and case_id not in seen_in_open:
                item["status"] = "status_unconfirmed"

    merged = sorted(
        by_case.values(),
        key=lambda x: (x.get("publishedAt") or x.get("firstSeenAt") or "", x.get("url") or ""),
        reverse=True,
    )
    return merged, meta


def collect_law_revisions(existing_laws: list[dict], max_revs: int = 8) -> tuple[list[dict], list[str]]:
    prev_by_id = {l["lawId"]: l for l in existing_laws if l.get("lawId")}
    out: list[dict] = []
    errors: list[str] = []

    for spec in WATCHED_LAWS:
        lid = spec["lawId"]
        api_url = f"https://laws.e-gov.go.jp/api/2/law_revisions/{lid}"
        try:
            payload = json.loads(fetch_text(api_url))
            revs_raw = payload.get("revisions", [])[:max_revs]
            revisions = []
            for rv in revs_raw:
                revisions.append(
                    {
                        "revisionId": rv.get("law_revision_id", ""),
                        "enforcementDate": rv.get("amendment_enforcement_date") or "",
                        "promulgateDate": rv.get("amendment_promulgate_date") or "",
                        "amendmentLawNum": rv.get("amendment_law_num") or "",
                        "amendmentLawTitle": rv.get("amendment_law_title") or "",
                        "status": rv.get("current_revision_status") or "",
                        "repealStatus": rv.get("repeal_status") or "",
                    }
                )
            latest_enforced = next(
                (r["enforcementDate"] for r in revisions if r.get("status") == "CurrentEnforced"),
                revisions[0]["enforcementDate"] if revisions else "",
            )
            out.append(
                {
                    "lawId": lid,
                    "title": spec["title"],
                    "category": spec["category"],
                    "themes": spec["themes"],
                    "officialUrl": f"https://laws.e-gov.go.jp/law/{lid}",
                    "apiUrl": api_url,
                    "latestEnforcementDate": latest_enforced,
                    "revisionCountCaptured": len(revisions),
                    "revisions": revisions,
                }
            )
            time.sleep(0.15)
        except Exception as exc:
            msg = f"law {lid} ({spec['title']}) fetch failed: {exc}"
            print(f"  [warn] {msg}", file=sys.stderr)
            errors.append(msg)
            if lid in prev_by_id:
                out.append(prev_by_id[lid])

    return out, errors


def main() -> None:
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    existing: dict = {}
    if OUT_PATH.exists():
        try:
            existing = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    print("[regulatory] Collecting e-Gov public comment RSS (open & result)...")
    pcm_items, pcm_meta = collect_public_comments(existing.get("publicComments", []))

    print(f"[regulatory] Collecting e-Gov Laws API v2 revisions ({len(WATCHED_LAWS)} core university laws)...")
    laws, law_errors = collect_law_revisions(existing.get("laws", []))

    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    payload = {
        "schemaVersion": "1.0.0",
        "collectedAt": now_iso,
        "attribution": {
            "sources": [
                "e-Gov パブリック・コメント（デジタル庁）",
                "e-Gov 法令検索・法令API Version 2（デジタル庁）",
            ],
            "licenseBasis": "公共データ利用規約（第1.0版）・政府標準利用規約（第2.0版）に準拠し、公式URLへ直リンクしています。",
            "note": "パブリック・コメントRSSは直近新着のみ配信されるため、日次収集による蓄積データです。最新・網羅確認は必ずe-Gov公式ページをご確認ください。",
        },
        "stats": {
            "publicCommentCount": len(pcm_items),
            "openPublicCommentCount": sum(1 for x in pcm_items if x.get("status") == "open"),
            "resultPublicCommentCount": sum(1 for x in pcm_items if x.get("status") == "result"),
            "lawCount": len(laws),
            "totalRevisionsCaptured": sum(len(l.get("revisions", [])) for l in laws),
        },
        "collectMeta": {
            "publicComments": pcm_meta,
            "lawErrors": law_errors,
        },
        "publicComments": pcm_items,
        "laws": laws,
    }

    # JSON の応答には UTF-8 にできない文字（孤立サロゲート）が入り得る。その文字だけ ? にして全体は残す。
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", errors="replace")
    print(
        f"[regulatory] Saved {OUT_PATH} "
        f"(publicComments={len(pcm_items)}, laws={len(laws)}, "
        f"revisions={payload['stats']['totalRevisionsCaptured']}, "
        f"errors={len(pcm_meta['errors']) + len(law_errors)})"
    )


if __name__ == "__main__":
    main()
