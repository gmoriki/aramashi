#!/usr/bin/env python3
"""
国立国会図書館 国会会議録検索システムAPI（https://kokkai.ndl.go.jp/api/）から、
衆議院文部科学委員会・参議院文教科学委員会における「大学」言及回（2001年〜現在）を
全期間自動収集し、data/raw/diet_archive.json に保存する。

特徴:
- 認証不要の公式公開JSON APIのみを使用（民間サイトへの依存ゼロ）。
- 過去全期間（2001〜）は meeting_list API（100件/頁）で高速に取得。
- 直近分（2025年〜現在）は meeting API から冒頭の「本日の会議に付した案件」を抽出し、
  公式の審議案件名を見出し・議題へ反映する（既取得分はキャッシュ再利用）。
"""

from __future__ import annotations

import json
import re
import sys
import time
import unicodedata
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path

import source_guard as sg

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "raw" / "diet_archive.json"

USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"
JST = timezone(timedelta(hours=9))

COMMITTEES = [
    ("衆議院", "文部科学委員会", "shu", "衆院文科委"),
    ("参議院", "文教科学委員会", "san", "参院文教委"),
]
START_DATE = "2001-01-01"
ENRICH_AGENDA_FROM = "2025-01-01"


def fetch_json(url: str, timeout: int = 25, retries: int = 3) -> dict:
    last_exc: Exception | None = None
    for attempt in range(retries):
        try:
            headers = {"User-Agent": USER_AGENT, "Accept-Encoding": "gzip"}
            with sg.open_official(url, headers, timeout=timeout) as resp:
                raw = sg.read_response(resp)
            return json.loads(raw.decode("utf-8"))
        except Exception as exc:
            last_exc = exc
            if attempt + 1 < retries:
                time.sleep(0.8 * (attempt + 1))
    assert last_exc is not None
    raise last_exc


def extract_anken_from_info_speech(speech_text: str) -> list[str]:
    if not speech_text:
        return []
    text = unicodedata.normalize("NFKC", speech_text)
    m = re.search(
        r"本日の会議に付した案件\s*\n(.*?)(?:\n\s*(?:○|出席|政府参考人|委員以外の出席者|会議に付した案件以外の|$)|\Z)",
        text,
        re.S,
    )
    if not m:
        m = re.search(r"付託された案件\s*\n(.*?)(?:\n\s*(?:○|出席|$)|\Z)", text, re.S)
    if not m:
        return []
    items: list[str] = []
    for raw_line in m.group(1).splitlines():
        line = re.sub(r"^[\s　・\-－●○①-⑳0-9一二三四五六七八九十、．\.]+", "", raw_line).strip()
        if not line or len(line) < 3:
            continue
        if re.fullmatch(r"[―─ー=＝\-－◇◇◆○●□■・\s]+", line) or "――――" in line:
            continue
        if any(skip in line for skip in ("本日の会議", "出席委員", "出席国務大臣", "政府参考人", "事務局", "○", "本日の会議に付した案件")):
            break
        if line not in items:
            items.append(line)
    return items[:8]


def fetch_recent_agendas(house: str, meeting_name: str, existing_by_issue: dict[str, dict]) -> dict[str, list[str]]:
    agendas: dict[str, list[str]] = {}
    start = 1
    while True:
        params = urllib.parse.urlencode(
            {
                "nameOfHouse": house,
                "nameOfMeeting": meeting_name,
                "any": "大学",
                "from": ENRICH_AGENDA_FROM,
                "maximumRecords": 10,
                "startRecord": start,
                "recordPacking": "json",
            }
        )
        data = fetch_json("https://kokkai.ndl.go.jp/api/meeting?" + params)
        records = data.get("meetingRecord") or []
        if not records:
            break
        for r in records:
            iid = r.get("issueID", "")
            if not iid:
                continue
            speeches = r.get("speechRecord") or []
            if speeches and speeches[0].get("speaker") == "会議録情報":
                ag = extract_anken_from_info_speech(speeches[0].get("speech") or "")
                if ag:
                    agendas[iid] = ag
        nxt = data.get("nextRecordPosition")
        if not nxt:
            break
        start = int(nxt)
        time.sleep(0.25)
    return agendas


def collect_committee(
    house: str,
    meeting_name: str,
    code: str,
    short_prefix: str,
    existing_by_issue: dict[str, dict],
    records_out: list[dict],
    failures: list[str],
) -> None:
    try:
        recent_agendas = fetch_recent_agendas(house, meeting_name, existing_by_issue)
    except Exception as exc:
        failures.append(f"agenda: {exc or type(exc).__name__}")
        recent_agendas = {}
    print(f"[diet] {house}{meeting_name}: fetched recent agendas ({len(recent_agendas)} sessions since {ENRICH_AGENDA_FROM})", flush=True)

    expected = 0
    skipped: set[str] = set()
    missing_total = False
    start = 1
    while True:
        params = urllib.parse.urlencode(
            {
                "nameOfHouse": house,
                "nameOfMeeting": meeting_name,
                "any": "大学",
                "from": START_DATE,
                "maximumRecords": 100,
                "startRecord": start,
                "recordPacking": "json",
            }
        )
        data = fetch_json("https://kokkai.ndl.go.jp/api/meeting_list?" + params)
        if data.get("numberOfRecords") is None:
            missing_total = True
        else:
            expected = max(expected, int(data["numberOfRecords"]))
        batch = data.get("meetingRecord") or []
        if not batch:
            break

        for r in batch:
            iid = r.get("issueID") or ""
            date_iso = r.get("date") or ""
            session = sg.bounded_int(r.get("session")) or 0
            issue = r.get("issue") or ""
            if not iid or not date_iso:
                continue
            if not sg.checked_iso_date(date_iso):
                # 日付が異常な1件だけを飛ばす。前回の記録があればそれを残す。
                failures.append(f"invalid date: {iid}")
                skipped.add(iid)
                if iid in existing_by_issue:
                    records_out.append(existing_by_issue[iid])
                    skipped.discard(iid)
                continue

            speakers: list[str] = []
            for sp in r.get("speechRecord") or []:
                name = (sp.get("speaker") or "").strip()
                if name and name != "会議録情報" and name not in speakers:
                    speakers.append(name)

            prev = existing_by_issue.get(iid) or {}
            raw_agenda = recent_agendas.get(iid) or prev.get("agenda") or []
            agenda = [
                a for a in raw_agenda
                if a and not re.fullmatch(r"[―─ー=＝\-－◇◇◆○●□■・\s]+", a) and "――――" not in a
            ]

            procedural_kws = (
                "理事の",
                "理事選任",
                "国政調査",
                "閉会中審査",
                "参考人出頭",
                "委員派遣",
                "小委員会",
                "請願",
                "陳情",
                "委員長挨拶",
                "委員長の互選",
                "調査承認要求",
                "連合審査会",
            )
            substantive_ag = [a for a in agenda if not any(pk in a for pk in procedural_kws)]
            picked_ag = substantive_ag[0] if substantive_ag else ""

            if picked_ag:
                first_ag = picked_ag
                if len(first_ag) > 48:
                    first_ag = first_ag[:45]
                    if first_ag.count("(") > first_ag.count(")"):
                        first_ag = first_ag[: first_ag.rfind("(")]
                    if first_ag.count("（") > first_ag.count("）"):
                        first_ag = first_ag[: first_ag.rfind("（")]
                    first_ag = first_ag.rstrip("（(「・ ") + "…"
                headline = f"{short_prefix}（{issue}）：{first_ag}"
            elif speakers:
                sp_preview = "・".join(speakers[:3]) + ("ほか" if len(speakers) > 3 else "")
                headline = f"{short_prefix} 第{session}回国会 {issue}（大学関連質疑：{sp_preview}）"
            else:
                headline = f"{short_prefix} 第{session}回国会 {issue}（大学関連質疑）"

            docs: list[dict] = []
            if r.get("pdfURL"):
                docs.append(
                    {
                        "title": f"第{session}回国会 {house}{meeting_name} {issue} 会議録PDF",
                        "url": r["pdfURL"],
                        "size": "PDF",
                    }
                )

            records_out.append(
                {
                    "id": f"diet-{code}-{iid}",
                    "issueID": iid,
                    "house": house,
                    "councilId": "diet-mext",
                    "councilName": "国会 文科・文教委員会",
                    "councilFullName": "国会 衆議院文部科学委員会・参議院文教科学委員会",
                    "councilCategory": "国会審議",
                    "sessionNumber": session,
                    "heading": f"第{session}回国会 {house}{meeting_name} {issue}（{date_iso}）",
                    "headline": headline,
                    "date": date_iso,
                    "agenda": agenda,
                    "speakers": speakers[:15],
                    "documents": docs,
                    "sourceIndexUrl": "https://kokkai.ndl.go.jp/",
                    "sourceArchive": "ndl-kokkai",
                    "noticeUrl": None,
                    "materialsUrl": None,
                    "minutesUrl": r.get("meetingURL") or f"https://kokkai.ndl.go.jp/txt/{iid}",
                    "minutesType": "国会会議録",
                    "minutesStatus": "published",
                }
            )

        nxt = data.get("nextRecordPosition")
        if not nxt:
            break
        start = int(nxt)
        time.sleep(0.2)

    print(f"[diet] {house}{meeting_name}: collected {len(records_out)} university-related sessions", flush=True)
    count = len({r["id"] for r in records_out})
    if count + len(skipped) < expected:
        raise ValueError(f"received {count} of {expected} records")
    if (missing_total or not count) and any(m.get("house") == house for m in existing_by_issue.values()):
        raise ValueError("missing numberOfRecords" if missing_total else "0 records")


def main() -> None:
    existing_by_issue: dict[str, dict] = {}
    if OUT_PATH.exists():
        try:
            old = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            for m in old.get("meetings", []):
                if m.get("issueID"):
                    existing_by_issue[m["issueID"]] = m
        except Exception:
            pass

    collect_errors = []
    all_records: list[dict] = []
    seen_ids: set[str] = set()
    for house, mname, code, prefix in COMMITTEES:
        recs = []
        failures = []
        try:
            collect_committee(house, mname, code, prefix, existing_by_issue, recs, failures)
        except Exception as exc:
            failures.append(f"meeting_list: {exc or type(exc).__name__}")
            recs.extend(m for m in existing_by_issue.values() if m.get("house") == house)
        if failures:
            collect_errors.append({"councilId": "diet-mext", "source": house, "error": "; ".join(failures)})
        for r in recs:
            if r["id"] not in seen_ids:
                seen_ids.add(r["id"])
                all_records.append(r)

    all_records.sort(key=lambda x: (x.get("date") or "", x.get("id") or ""), reverse=True)
    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    dates = sorted([m["date"] for m in all_records if m.get("date")])
    payload = {
        "collectedAt": now_iso,
        "source": "ndl-kokkai-api",
        "count": len(all_records),
        "span": f"{dates[0]}..{dates[-1]}" if dates else "",
        "meetings": all_records,
        "collectErrors": collect_errors,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload["meetings"], refused = sg.sanitize_meetings(all_records, {m["id"]: m for m in existing_by_issue.values() if m.get("id")})
    if refused:
        print(f"refused URLs: {refused}", file=sys.stderr)
    # JSON の応答には UTF-8 にできない文字（孤立サロゲート）が入り得る。その文字だけ ? にして全体は残す。
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", errors="replace")
    print(f"[diet] Saved {OUT_PATH} ({len(all_records)} sessions, span={payload['span']})")


if __name__ == "__main__":
    main()
