#!/usr/bin/env python3
"""
data/raw/meetings_raw.json と data/enriched/*.json と data/curated/*.json と
pipeline/sources.json を統合し、Astroフロントエンドが読み込む src/data/dataset.json を生成する。

- 直近の主要会議（data/enriched/*.json および data/curated/*.json）は詳しい要約・前回変化・確認実務付き
- それ以前の過去回次は、文科省公開HTMLの公式議題・配付資料PDF直リンク・公式議事録リンクによる軽量アーカイブ
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

from llm_guard import clean_enriched

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
RAW_PATH = ROOT / "data" / "raw" / "meetings_raw.json"
WARP_PATH = ROOT / "data" / "raw" / "warp_archive.json"
HISTORICAL_PATH = ROOT / "data" / "raw" / "historical_archive.json"
CABINET_PATH = ROOT / "data" / "raw" / "cabinet_archive.json"
DIET_PATH = ROOT / "data" / "raw" / "diet_archive.json"
ENRICHED_DIR = ROOT / "data" / "enriched"
OUT_PATH = ROOT / "src" / "data" / "dataset.json"

JST = timezone(timedelta(hours=9))

THEME_KEYWORDS: dict[str, list[str]] = {
    "quality-assurance": [
        "認証評価",
        "質保証",
        "設置基準",
        "評価の在り方",
        "大学情報",
        "教学マネジメント",
        "大学評価",
        "自己点検・評価",
        "第三者評価",
        "全国学生調査",
        "教育課程等特例",
    ],
    "university-finance": [
        "運営費交付金",
        "中期目標",
        "地域大学",
        "私立大学",
        "私学",
        "大学病院",
        "大学経営",
        "法人経営",
        "国立大学法人評価",
        "地方創生",
        "地方の大学",
        "修学支援",
        "資産運用",
        "会計基準",
        "ガバナンス・コード",
        "私学共済",
        "施設整備",
        "組織及び業務全般",
    ],
    "chi-no-sowa": [
        "知の総和",
        "2040",
        "高等教育の在り方",
        "将来構想",
        "グランドデザイン",
        "教育振興基本計画",
        "規模適正化",
        "大学改革",
        "高等教育計画",
        "大学の在り方",
        "大学分科会",
        "入学定員",
        "入学者選抜",
        "大学入試",
        "共通テスト",
    ],
    "ax-generative-ai": [
        "生成AI",
        "デジタル学習基盤",
        "大学DX",
        "教育DX",
        "校務DX",
        "AI時代",
        "情報活用能力",
        "データ基盤",
        "エージェントAI",
        "デジタル人材",
        "数理・データサイエンス",
        "AI for Science",
        "デジタル・ライブラリー",
        "オープンアクセス",
    ],
    "graduate-kosen": [
        "大学院教育",
        "大学院の",
        "大学院改革",
        "大学院評価",
        "研究科",
        "博士",
        "高専",
        "高等専門学校",
        "科研費",
        "科学研究費",
        "研究費",
        "学術研究",
        "教育課程等特例",
        "国際卓越研究大学",
        "ジョブ型研究インターン",
        "共同利用・共同研究",
        "人文学・社会科学",
        "研究環境基盤",
        "科学の再興",
    ],
    "faculty-staff-sd": [
        "教職",
        "教員養成",
        "教職員",
        "FD",
        "SD",
        "教員免許",
        "免許状",
        "教師",
        "私学共済",
    ],
}

# 現行会議のテーマ推定を変えず、旧答申の用語を補う。
HISTORICAL_THEME_KEYWORDS = {
    "graduate-kosen": ["大学院入学", "大学院設置基準"],
    "faculty-staff-sd": ["教員の養成", "大学教員の任期制"],
    "university-finance": ["育英奨学", "教育に伴う経済的負担"],
}

PROCEDURAL_AGENDA_PATTERNS = (
    "その他",
    "開会",
    "閉会",
    "連絡事項",
    "議事",
    "大臣挨拶",
    "大臣等挨拶",
    "冒頭挨拶",
    "開会挨拶",
    "挨拶",
    "あいさつ",
    "今後の日程",
    "今後のスケジュール",
    "運営規則",
    "議事運営",
    "会議の公開",
    "公開について",
    "委員紹介",
    "会長の選任",
    "部会長の選任",
    "委員長の選任",
    "委員長選任",
    "主査の選任",
    "分科会長の選任",
    "座長の選任",
    "委員長代理",
    "部会長代理",
    "副会長の選任",
    "専門部会への分属",
    "分科会分属",
)


def clean_agenda_item(text: str) -> str:
    s = (text or "").strip()
    # 先頭の記号・丸数字・括弧付き番号・区切り記号付き連番のみ除去（本文中の「1人1台」「2019年度」「8月5日」「2040年」等は保護）
    s = re.sub(r"^[\s・\-●○■□◆◇▶①-⑳]+", "", s)
    s = re.sub(r"^[（\(]\s*[0-9０-９一二三四五六七八九十]+\s*[）\)]\s*", "", s)
    s = re.sub(r"^[0-9０-９]{1,2}\s*[\.．、）\)]\s*", "", s)
    s = re.sub(r"^[0-9０-９]{1,2}\s+(?!年度|年|月|日|人|台|割|回)", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    # 末尾の閉じ括弧欠落（例: 「委員長選任について(書面による意見聴取」）を補完
    if s.count("(") == s.count(")") + 1 and s.rfind("(") > s.rfind(")"):
        s += ")"
    elif s.count("（") == s.count("）") + 1 and s.rfind("（") > s.rfind("）"):
        s += "）"
    return s


def is_procedural_agenda(item: str) -> bool:
    if item in PROCEDURAL_AGENDA_PATTERNS:
        return True
    return any(
        kw in item
        for kw in (
            "選任について",
            "選任等について",
            "の選任",
            "議事運営規則",
            "運営規則",
            "会議の公開",
            "公開の取扱い",
            "委員紹介",
            "分科会分属",
            "今後の日程",
        )
    ) and len(item) <= 36


def truncate_clean(text: str, max_len: int = 72) -> str:
    if len(text) <= max_len:
        return text
    trimmed = text[: max_len - 4]
    if trimmed.count("(") > trimmed.count(")"):
        trimmed = trimmed[: trimmed.rfind("(")]
    if trimmed.count("（") > trimmed.count("）"):
        trimmed = trimmed[: trimmed.rfind("（")]
    trimmed = trimmed.rstrip("（(「・／ ")
    return f"{trimmed}…"


def build_archive_headline(meeting: dict) -> str:
    agenda = [clean_agenda_item(a) for a in meeting.get("agenda", [])]
    agenda = [
        a
        for a in agenda
        if a
        and a not in ("その他", "開会", "閉会", "連絡事項", "議事", "大臣挨拶", "大臣等挨拶", "冒頭挨拶", "開会挨拶", "挨拶", "あいさつ")
        and ":委員" not in a
        and "：委員" not in a
        and "事務局から" not in a
        and not a.endswith("挨拶があった。")
    ]
    substantive = [a for a in agenda if not is_procedural_agenda(a)]
    chosen = substantive if substantive else agenda

    if chosen:
        if len(chosen) >= 2 and len(chosen[0]) + len(chosen[1]) + 1 <= 54:
            return f"{chosen[0]}／{chosen[1]}"
        return truncate_clean(chosen[0], 72)

    docs = [
        d.get("title", "")
        for d in meeting.get("documents", [])
        if d.get("title") and not any(skip in d["title"] for skip in ("議事次第", "座席表", "名簿", "開催要項"))
    ]
    if docs:
        first = re.sub(r"^[【\[]?資料\s*[0-9０-９\-－・]*[】\]]?\s*", "", docs[0]).strip()
        if first:
            return truncate_clean(first, 72)

    term = meeting.get("termLabel")
    sess_lbl = f"{term} 第{meeting['sessionNumber']}回" if term else f"第{meeting['sessionNumber']}回"
    return f"{meeting['councilName']} {sess_lbl}"


def infer_archive_themes(meeting: dict, council_cfg: dict, valid_themes: set[str]) -> list[str]:
    text = " ".join(
        [
            meeting.get("heading", ""),
            meeting.get("pageTitle", ""),
            " ".join(meeting.get("agenda", [])),
            " ".join(d.get("title", "") for d in meeting.get("documents", [])[:6]),
        ]
    )
    defaults = [t for t in council_cfg.get("defaultThemes", []) if t in valid_themes]
    result: list[str] = list(defaults)

    for slug, kws in THEME_KEYWORDS.items():
        if slug not in valid_themes or slug in result:
            continue
        # 教員養成部会の「大学院における教職課程」等を大学院部会テーマへ誤配属しない
        if slug == "graduate-kosen" and meeting.get("councilId") == "kyoin-yosei":
            if not any(kw in text for kw in ("博士", "科研費", "高専", "高等専門学校", "学術研究")):
                continue
        if council_cfg.get("groupId") == "historical":
            kws = kws + HISTORICAL_THEME_KEYWORDS.get(slug, [])
        if any(kw in text for kw in kws):
            result.append(slug)

    return result[:3]


def main() -> None:
    if not RAW_PATH.exists():
        print("[error] meetings_raw.json not found.", file=sys.stderr)
        sys.exit(1)

    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    warp_meetings: list[dict] = []
    if WARP_PATH.exists():
        try:
            warp_meetings = json.loads(WARP_PATH.read_text(encoding="utf-8")).get("meetings", [])
        except Exception as exc:
            print(f"[warn] Could not read {WARP_PATH}: {exc}", file=sys.stderr)

    if HISTORICAL_PATH.exists():
        try:
            historical = json.loads(HISTORICAL_PATH.read_text(encoding="utf-8")).get("meetings", [])
            warp_meetings.extend(historical)
        except Exception as exc:
            print(f"[warn] Could not read {HISTORICAL_PATH}: {exc}", file=sys.stderr)

    cabinet_meetings: list[dict] = []
    if CABINET_PATH.exists():
        try:
            cabinet_meetings = json.loads(CABINET_PATH.read_text(encoding="utf-8")).get("meetings", [])
        except Exception as exc:
            print(f"[warn] Could not read {CABINET_PATH}: {exc}", file=sys.stderr)

    diet_meetings: list[dict] = []
    if DIET_PATH.exists():
        try:
            diet_meetings = json.loads(DIET_PATH.read_text(encoding="utf-8")).get("meetings", [])
        except Exception as exc:
            print(f"[warn] Could not read {DIET_PATH}: {exc}", file=sys.stderr)

    # 先に curated 国会詳細レコードの (house, date) を把握し、NDL API との同日重複を防ぐ
    curated_dir = ROOT / "data" / "curated"
    curated_records: list[dict] = []
    curated_diet_keys: set[tuple[str, str]] = set()
    if curated_dir.exists():
        for cfile in sorted(curated_dir.glob("*.json")):
            cm = json.loads(cfile.read_text(encoding="utf-8"))
            curated_records.append(cm)
            if cm.get("councilId") == "diet-mext" and cm.get("date"):
                h = "衆議院" if ("衆議院" in cm.get("heading", "") or cm.get("id", "").startswith("diet-shu-")) else "参議院"
                curated_diet_keys.add((h, cm["date"]))

    valid_phases = set(sources["phases"])
    valid_themes = {t["slug"] for t in sources["themes"]}
    council_cfg_by_id = {c["id"]: c for c in sources["councils"]}

    merged_meetings: list[dict] = []
    seen_ids: set[str] = set()

    held_meetings = []
    held_summaries = []
    doc_digests_by_mid: dict[str, dict[str, set[str]]] = {}

    def merge_meeting(m):
        mid = m["id"]
        if not all(isinstance(m[k], str) and m[k].strip() for k in ("id", "councilId", "heading")):
            raise ValueError("missing meeting field")
        if m["sessionNumber"] is not None and type(m["sessionNumber"]) is not int:
            raise ValueError("invalid sessionNumber")
        docs = m.get("documents", [])
        if not isinstance(docs, list) or not all(isinstance(d, dict) and isinstance(d.get("url"), str) for d in docs):
            raise ValueError("invalid documents")
        if mid in seen_ids:
            return
        if not m.get("date") and m.get("minutesStatus") != "scheduled":
            held_meetings.append({"id": mid, "reason": "undated"})
            return
        if m.get("date") and not isinstance(m["date"], str):
            raise ValueError("invalid date")
        if m["councilId"] == "diet-mext" and m.get("house") and (m["house"], m.get("date")) in curated_diet_keys:
            return

        dmap: dict[str, set[str]] = {}
        std = m.get("sourceTextDigest") if isinstance(m.get("sourceTextDigest"), dict) else {}
        for dd in std.get("extractedDocuments") or []:
            if not isinstance(dd, dict):
                continue
            u = (dd.get("url") or "").strip()
            sha = (dd.get("pdfSha256") or "").strip()
            if u and sha:
                dmap.setdefault(u, set()).add(sha)
        http_pdfs = (m.get("httpMeta") or {}).get("pdfs") if isinstance(m.get("httpMeta"), dict) else None
        if isinstance(http_pdfs, dict):
            for u, meta in http_pdfs.items():
                if isinstance(meta, dict) and (meta.get("sha256") or "").strip():
                    dmap.setdefault(u, set()).add(meta["sha256"].strip())
        if dmap:
            doc_digests_by_mid[mid] = dmap

        e_path = ENRICHED_DIR / f"{mid}.json"
        enriched = None
        try:
            data = json.loads(e_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except (OSError, ValueError, RecursionError):
            held_summaries.append({"id": mid, "reason": "invalid_json"})
        else:
            enriched, problems = clean_enriched(data, sources, saved=True)
            if enriched is None or problems:
                reason = "invalid_summary" if enriched is None else "repaired"
                held_summaries.append({"id": mid, "reason": reason})
        has_detailed = enriched is not None
        council_cfg = council_cfg_by_id.get(m["councilId"], {})

        if has_detailed:
            enriched_at = enriched.get("enrichedAt") if isinstance(enriched.get("enrichedAt"), str) else None
            enriched_hash = enriched.get("contentHash") or None
            raw_hash = m.get("contentHash") or None
            # curated かどうかに関わらず、根拠ハッシュが変化していれば要再確認(summaryStale)として検知する
            summary_stale = bool(enriched_hash and raw_hash and enriched_hash != raw_hash)
            primary_verification = enriched.get("primarySourceVerification")
            phase = enriched.get("phase") if enriched.get("phase") in valid_phases else sources["phases"][0]
            themes = [t for t in enriched.get("themes", []) if t in valid_themes] or infer_archive_themes(m, council_cfg, valid_themes)
            headline = enriched.get("headline") or build_archive_headline(m)
            summary = enriched.get("summary") or []
            departments = enriched.get("departments") or []
            diff_prev = enriched.get("diffFromPrevious") or {"hasDiff": False, "previousRef": "", "points": []}
            action_items = enriched.get("actionItems") or []
            minutes_highlights = enriched.get("minutesHighlights") or []
            doc_notes_by_url = {n.get("url"): n.get("note", "") for n in enriched.get("documentNotes", []) if n.get("url")}
            doc_notes_by_title = {n.get("title"): n.get("note", "") for n in enriched.get("documentNotes", []) if n.get("title")}
        else:
            enriched_at = None
            enriched_hash = None
            raw_hash = m.get("contentHash") or None
            summary_stale = False
            primary_verification = None
            phase = ""
            themes = infer_archive_themes(m, council_cfg, valid_themes)
            headline = m.get("headline") or build_archive_headline(m)
            summary = m.get("summary", []) if council_cfg.get("groupId") == "historical" else []
            has_detailed = bool(summary)
            departments = []
            diff_prev = {"hasDiff": False, "previousRef": "", "points": []}
            action_items = []
            minutes_highlights = []
            doc_notes_by_url = {}
            doc_notes_by_title = {}

        documents = []
        for d in m.get("documents", []):
            d_title = (d.get("title") or "").strip()
            if d_title.count("(") == d_title.count(")") + 1 and d_title.rfind("(") > d_title.rfind(")"):
                d_title += ")"
            elif d_title.count("（") == d_title.count("）") + 1 and d_title.rfind("（") > d_title.rfind("）"):
                d_title += "）"
            note = doc_notes_by_url.get(d["url"]) or doc_notes_by_title.get(d["title"]) or ""
            documents.append(
                {
                    "title": d_title,
                    "url": d["url"],
                    "size": d.get("size", ""),
                    "note": note,
                }
            )

        date_str = m.get("date") or ""
        raw_status = m.get("minutesStatus", "pending")
        if raw_status == "pending" and (m.get("sourceArchive") == "ndl-warp" or (date_str and date_str < "2024-01-01")):
            minutes_status = "materials_only"
        else:
            minutes_status = raw_status

        cleaned_agenda = [clean_agenda_item(a) for a in (m.get("agenda") or []) if clean_agenda_item(a)]

        # 利用者が再確認する意味のある最新更新（議事録公開・要約更新・内容ハッシュ変更検知）を確定
        # lastCheckedAt（巡回時刻）は使わず、実際に内容変化が検知された contentHashChangedAt のみを使用する。
        update_candidates: list[tuple[str, str, str]] = []
        min_det = m.get("minutesDetectedAt")
        if min_det:
            update_candidates.append((str(min_det), "minutes", f"minutes:{str(min_det)[:10]}"))
        if enriched_at:
            update_candidates.append((str(enriched_at), "summary", f"summary:{str(enriched_at)[:10]}"))
        hash_changed_at = m.get("contentHashChangedAt")
        if hash_changed_at:
            hc = str(hash_changed_at)
            # 議事録公開検知と同一収集時刻のハッシュ変化のみ重複除外し、同日後の追加資料差し替えは検知する
            same_run_as_minutes = bool(min_det and hc == str(min_det))
            if not same_run_as_minutes:
                update_candidates.append((hc, "materials", f"materials:{(raw_hash or hc[:10])[:10]}"))
        latest_update = None
        if update_candidates:
            kind_priority = {"minutes": 3, "materials": 2, "summary": 1}
            # 同日内の表示種別は minutes > materials > summary を優先しつつ、
            # 後続の実質変更（materials）が同日後に起きた場合は最新時刻と版へ反映する
            latest_dt = max(c[0] for c in update_candidates)
            update_candidates.sort(key=lambda x: (x[0][:10], kind_priority.get(x[1], 0), x[0]), reverse=True)
            top_dt, top_kind, top_rev = update_candidates[0]
            later_materials = [c for c in update_candidates if c[1] == "materials" and c[0] > top_dt]
            if later_materials:
                mat_dt, _, mat_rev = max(later_materials, key=lambda x: x[0])
                latest_update = {
                    "kind": top_kind,
                    "detectedAt": mat_dt,
                    "revision": f"{top_rev}+{mat_rev}",
                }
            else:
                latest_update = {
                    "kind": top_kind,
                    "detectedAt": top_dt if top_kind != "minutes" or latest_dt[:10] == top_dt[:10] else latest_dt,
                    "revision": top_rev,
                }

        merged_meetings.append(
            {
                "id": m["id"],
                "councilId": m["councilId"],
                "councilName": council_cfg.get("name") or m["councilName"],
                "councilFullName": council_cfg.get("fullName") or m["councilFullName"],
                "councilCategory": council_cfg.get("category") or m["councilCategory"],
                "sessionNumber": m["sessionNumber"],
                "termLabel": m.get("termLabel") or None,
                "date": date_str,
                "heading": m["heading"],
                "headline": headline,
                "hasDetailedSummary": has_detailed,
                "enrichedAt": enriched_at,
                "summaryStale": summary_stale,
                "latestUpdate": latest_update,
                "sourceContentHash": raw_hash,
                "enrichedContentHash": enriched_hash,
                "primarySourceVerification": primary_verification,
                "lastCheckedAt": m.get("lastCheckedAt"),
                "lastAttemptedAt": m.get("lastAttemptedAt"),
                "summary": summary,
                "phase": phase,
                "departments": departments,
                "themes": themes,
                "agenda": cleaned_agenda,
                "minutesStatus": minutes_status,
                "minutesDetectedAt": m.get("minutesDetectedAt"),
                "minutesType": m.get("minutesType"),
                "noticeUrl": m.get("noticeUrl"),
                "materialsUrl": m.get("materialsUrl"),
                "minutesUrl": m.get("minutesUrl"),
                "sourceIndexUrl": m.get("sourceIndexUrl"),
                "sourceArchive": m.get("sourceArchive"),
                "diffFromPrevious": diff_prev,
                "actionItems": action_items,
                "documents": documents,
                "referenceLinks": m.get("referenceLinks") or [],
                "minutesHighlights": minutes_highlights,
            }
        )

        seen_ids.add(mid)

    for m in [*raw["meetings"], *warp_meetings, *cabinet_meetings, *diet_meetings]:
        try:
            merge_meeting(m)
        except Exception:
            mid = m.get("id") if isinstance(m, dict) else None
            held_meetings.append({"id": mid if isinstance(mid, str) else "", "reason": "malformed"})

    # 全会議マージ後、diffFromPrevious.evidence の根拠URLおよびPDFダイジェストを前回・今回の現行資料と照合し、
    # 削除済みPDFへのリンク除去および同一URL差し替え時の旧pdfPage除去を行う
    doc_urls_by_mid: dict[str, set[str]] = {
        m["id"]: {(d.get("url") or "").strip() for d in (m.get("documents") or []) if (d.get("url") or "").strip()}
        for m in merged_meetings
    }
    def clean_evidence_side(
        side: object,
        allowed_urls: set[str],
        digest_map: dict[str, set[str]],
    ) -> dict | None:
        if not isinstance(side, dict):
            return None
        u = (side.get("url") or "").strip()
        if not u or u not in allowed_urls:
            return None
        cleaned = {k: v for k, v in side.items() if k != "docDigest"}
        if "pdfPage" in cleaned:
            saved_digest = str(side.get("docDigest") or "").strip()
            curr_digests = digest_map.get(u, set())
            if not saved_digest or saved_digest not in curr_digests:
                cleaned.pop("pdfPage", None)
        return cleaned

    for m in merged_meetings:
        diff = m.get("diffFromPrevious")
        if not isinstance(diff, dict):
            continue
        raw_ev = diff.get("evidence")
        if not isinstance(raw_ev, list):
            continue
        curr_urls = doc_urls_by_mid.get(m["id"], set())
        curr_digests = doc_digests_by_mid.get(m["id"], {})
        prev_mid = diff.get("previousMeetingId") or ""
        prev_urls = doc_urls_by_mid.get(prev_mid, set()) if prev_mid else set()
        prev_digests = doc_digests_by_mid.get(prev_mid, {}) if prev_mid else {}
        filtered_ev: list[dict] = []
        for item in raw_ev:
            if not isinstance(item, dict):
                continue
            new_item = {"pointIndex": item.get("pointIndex")}
            prev_clean = clean_evidence_side(item.get("previous"), prev_urls, prev_digests)
            if prev_clean:
                new_item["previous"] = prev_clean
            curr_clean = clean_evidence_side(item.get("current"), curr_urls, curr_digests)
            if curr_clean:
                new_item["current"] = curr_clean
            if "previous" in new_item or "current" in new_item:
                filtered_ev.append(new_item)
        if filtered_ev:
            diff["evidence"] = filtered_ev
        else:
            diff.pop("evidence", None)

    # 追加の国会審議レコード（data/curated/*.json）を統合
    for cm in curated_records:
        if cm["id"] in seen_ids:
            continue
        seen_ids.add(cm["id"])
        cm["hasDetailedSummary"] = True
        cm.pop("targetInstitutions", None)
        cm.pop("targetAttrs", None)
        merged_meetings.append(cm)

    merged_meetings.sort(key=lambda x: (x["date"] or "0000-00-00", x["sessionNumber"] or 0), reverse=True)

    # テーマごとに紐づく会議IDを集計
    themes_out = []
    for t in sources["themes"]:
        related = [m["id"] for m in merged_meetings if t["slug"] in m["themes"]]
        latest_date = next((m["date"] for m in merged_meetings if t["slug"] in m["themes"] and m["date"]), "")
        earliest_date = next((m["date"] for m in reversed(merged_meetings) if t["slug"] in m["themes"] and m["date"]), "")
        themes_out.append(
            {
                **t,
                "meetingIds": related,
                "meetingCount": len(related),
                "latestDate": latest_date,
                "earliestDate": earliest_date,
            }
        )

    valid_dates = [m["date"] for m in merged_meetings if m.get("date")]
    years = sorted({d[:4] for d in valid_dates if len(d) >= 4}, reverse=True)

    # 更新履歴（アラートマーク & NEWバッジ用）を構築
    collected_at_str = raw.get("collectedAt", "")
    enriched_items = [m for m in merged_meetings if m.get("enrichedAt")]
    enriched_items.sort(key=lambda x: (x.get("enrichedAt") or "", x.get("date") or ""), reverse=True)
    latest_enriched_at = enriched_items[0]["enrichedAt"] if enriched_items else ""

    updates_by_day: dict[str, list[dict]] = {}
    for m in enriched_items:
        day = (m.get("enrichedAt") or "")[:10]
        if not day:
            continue
        updates_by_day.setdefault(day, []).append(
            {
                "id": m["id"],
                "kind": "summary",
                "councilName": m["councilName"],
                "heading": m["heading"],
                "date": m["date"],
                "headline": m["headline"],
                "enrichedAt": m.get("enrichedAt") or "",
            }
        )

    update_days = [
        {
            "date": day,
            "count": len(items),
            "items": items[:12],
        }
        for day, items in sorted(updates_by_day.items(), key=lambda kv: kv[0], reverse=True)[:7]
    ]

    recent_meetings = [
        {
            "id": m["id"],
            "councilName": m["councilName"],
            "heading": m["heading"],
            "date": m["date"],
            "headline": m["headline"],
            "hasDetailedSummary": bool(m.get("hasDetailedSummary")),
        }
        for m in merged_meetings[:8]
        if m.get("date")
    ]

    # 2026年（最新年）AI要約カバレッジと直近14日間の日別アクティビティ（ミニ図解用）
    latest_year_str = max(valid_dates)[:4] if valid_dates else "2026"
    yr_meetings = [m for m in merged_meetings if (m.get("date") or "").startswith(latest_year_str)]
    yr_detailed = sum(1 for m in yr_meetings if m.get("hasDetailedSummary"))
    ref_day_str = (collected_at_str[:10] if len(collected_at_str) >= 10 else (max(valid_dates) if valid_dates else "2026-12-06"))
    try:
        ref_dt = datetime.strptime(ref_day_str, "%Y-%m-%d").date()
    except ValueError:
        ref_dt = datetime.now(JST).date()

    from datetime import timedelta
    meeting_count_by_day: dict[str, int] = {}
    detailed_count_by_day: dict[str, int] = {}
    for m in merged_meetings:
        d_str = m.get("date") or ""
        if d_str:
            meeting_count_by_day[d_str] = meeting_count_by_day.get(d_str, 0) + 1
            if m.get("hasDetailedSummary"):
                detailed_count_by_day[d_str] = detailed_count_by_day.get(d_str, 0) + 1

    daily_14 = []
    for offset in range(13, -1, -1):
        d_iso = (ref_dt - timedelta(days=offset)).isoformat()
        total_cnt = meeting_count_by_day.get(d_iso, 0)
        detailed_cnt = detailed_count_by_day.get(d_iso, 0)
        daily_14.append(
            {
                "date": d_iso,
                "meetingCount": total_cnt,
                "detailedCount": detailed_cnt,
                "basicCount": max(0, total_cnt - detailed_cnt),
            }
        )

    dataset = {
        "site": sources["site"],
        "generatedAt": datetime.now(JST).isoformat(timespec="seconds"),
        "collectedAt": collected_at_str,
        "recentUpdates": {
            "collectedAt": collected_at_str,
            "latestEnrichedAt": latest_enriched_at,
            "latestEnrichedDate": latest_enriched_at[:10] if latest_enriched_at else "",
            "latestMeetingDate": max(valid_dates) if valid_dates else "",
            "coverage": {
                "year": latest_year_str,
                "total": len(yr_meetings),
                "detailed": yr_detailed,
                "pct": round(yr_detailed / len(yr_meetings) * 100, 1) if yr_meetings else 0.0,
            },
            "daily14": daily_14,
            "days": update_days,
            "recentMeetings": recent_meetings,
        },
        "stats": {
            "meetingCount": len(merged_meetings),
            "detailedCount": sum(1 for m in merged_meetings if m.get("hasDetailedSummary")),
            "pendingMinutesCount": sum(1 for m in merged_meetings if m["minutesStatus"] == "pending"),
            "materialsOnlyCount": sum(1 for m in merged_meetings if m["minutesStatus"] == "materials_only"),
            "publishedMinutesCount": sum(1 for m in merged_meetings if m["minutesStatus"] == "published"),
            "scheduledCount": sum(1 for m in merged_meetings if m["minutesStatus"] == "scheduled"),
            "councilCount": len(sources["councils"]),
            "documentCount": sum(len(m["documents"]) for m in merged_meetings),
            "minDate": min(valid_dates) if valid_dates else "",
            "maxDate": max(valid_dates) if valid_dates else "",
            "years": years,
        },
        "councilGroups": sources.get("councilGroups", []),
        "councils": [
            {
                "id": c["id"],
                "groupId": c.get("groupId", ""),
                "role": c.get("role", ""),
                "shortLabel": c.get("shortLabel", c["name"]),
                "name": c["name"],
                "fullName": c["fullName"],
                "indexUrl": c["indexUrl"],
                "gijiListUrl": c.get("gijiListUrl", c["indexUrl"]),
                "category": c["category"],
                "summary": c.get("summary", ""),
                "meetingCount": sum(1 for m in merged_meetings if m["councilId"] == c["id"]),
                "pendingCount": sum(
                    1 for m in merged_meetings if m["councilId"] == c["id"] and m["minutesStatus"] == "pending"
                ),
                "latestDate": next((m["date"] for m in merged_meetings if m["councilId"] == c["id"] and m["date"]), ""),
                "earliestDate": next(
                    (m["date"] for m in reversed(merged_meetings) if m["councilId"] == c["id"] and m["date"]), ""
                ),
                "latestSession": next((m["sessionNumber"] for m in merged_meetings if m["councilId"] == c["id"]), None),
            }
            for c in sources["councils"]
        ],
        "phases": sources["phases"],
        "departments": sources["departments"],
        "themes": themes_out,
        "coverage": {
            "policySummary": (sources.get("universeMonitor") or {}).get("policySummary", ""),
            "parentIndexes": [
                {"id": p["id"], "name": p["name"], "url": p["url"]}
                for p in (sources.get("universeMonitor") or {}).get("parentIndexes", [])
            ],
            "pendingLaunch": (sources.get("universeMonitor") or {}).get("pendingLaunch", []),
            "excludedCount": len((sources.get("universeMonitor") or {}).get("excludedCouncils", [])),
            "excludedByCategory": [
                {
                    "category": cat,
                    "count": sum(
                        1
                        for e in (sources.get("universeMonitor") or {}).get("excludedCouncils", [])
                        if e.get("category") == cat
                    ),
                    "examples": [
                        e["name"]
                        for e in (sources.get("universeMonitor") or {}).get("excludedCouncils", [])
                        if e.get("category") == cat
                    ][:4],
                }
                for cat in dict.fromkeys(
                    e.get("category", "その他")
                    for e in (sources.get("universeMonitor") or {}).get("excludedCouncils", [])
                )
            ],
        },
        "meetings": merged_meetings,
        "heldMeetings": held_meetings,
        "heldSummaries": held_summaries,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(dataset, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"[dataset] Built {OUT_PATH} ({len(merged_meetings)} meetings, "
        f"{dataset['stats']['detailedCount']} detailed, {dataset['stats']['documentCount']} PDFs, "
        f"years={years[-1] if years else '-'}..{years[0] if years else '-'})"
    )


if __name__ == "__main__":
    main()
