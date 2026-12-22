#!/usr/bin/env python3
"""
src/data/dataset.json（単一ソース）から、AI・外部ツール向けの静的配信層を一括生成する。

生成物（public/ 配下 → Astro build 時に dist/ 直下へそのまま配信）:
  - public/api/v1/index.json          APIメタ・利用規約・エンドポイント一覧
  - public/api/v1/themes.json         全政策テーマ一覧
  - public/api/v1/councils.json       会議体グループ・全会議体一覧
  - public/api/v1/meetings.json       全会議の構造化インデックス
  - public/api/v1/meetings/<id>.json  個別会議の完全詳細JSON
  - public/api/v1/actions.json        全部署横断の確認実務・デッドライン一覧
  - public/llms.txt                   llmstxt.org 準拠のAI案内インデックス
  - public/llms-full.txt              全テーマ＋詳細要約付き全会議を凝縮した単一Markdown
  - public/md/themes/<slug>.md        テーマ別クリーンMarkdown
  - public/md/meetings/<id>.md        会議別クリーンMarkdown

原則:
  - 原本PDFは再配布せず、文部科学省・国会の公式URLのみを保持する。
  - 全出力に「出典・公共データ利用規約（第1.0版）／政府標準利用規約（第2.0版）準拠・AI要約と公式一次情報の区別」を明示する。
  - 既存データの後方互換を守るため、v1スキーマは追加のみ・既存キー非削除を原則とする。
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

ROOT = Path(__file__).resolve().parent.parent
DATASET_PATH = ROOT / "src" / "data" / "dataset.json"
VISUALS_PATH = ROOT / "src" / "data" / "visuals.json"
REGULATORY_RAW_PATH = ROOT / "data" / "raw" / "regulatory_raw.json"
PUBLIC_DIR = ROOT / "public"
API_V1_DIR = PUBLIC_DIR / "api" / "v1"
API_MEETINGS_DIR = API_V1_DIR / "meetings"
API_COUNCILS_DIR = API_V1_DIR / "councils"
MD_DIR = PUBLIC_DIR / "md"
MD_THEMES_DIR = MD_DIR / "themes"
MD_MEETINGS_DIR = MD_DIR / "meetings"

SCHEMA_VERSION = "1.0.0"

ATTRIBUTION = {
    "service": "あらまし（非公式）",
    "creator": "森木銀河 (gmoriki)",
    "creatorUrl": "https://gmoriki.com/",
    "termsUrl": "https://aramashi.app/terms/",
    "officialAffiliation": "文部科学省・中央教育審議会・国会その他いかなる行政機関とも無関係です。",
    "licenseBasis": "文部科学省・内閣府・内閣官房・デジタル庁・財務省の各公開ページ（公共データ利用規約第1.0版／政府標準利用規約第2.0版・CC BY 4.0互換）、国立国会図書館 WARP、国会会議録検索システムAPIの公開情報に基づき、公式URLを参照・構造化しています。",
    "originalPdfRedistribution": False,
    "rssUsed": False,
    "youtubeTranscribed": False,
    "usageNotice": "要約・前回からの変化・確認実務は編集・AI補助による二次整理です。引用・学内判断の際は必ず同梱の公式URL（materialsUrl / minutesUrl / documents[].url）で一次資料を確認してください。",
}


def join_base(base_path: str, rel: str) -> str:
    b = base_path or "/"
    if not b.endswith("/"):
        b += "/"
    return f"{b}{rel.lstrip('/')}"


def abs_url(site_origin: str, base_path: str, rel: str) -> str:
    return f"{site_origin.rstrip('/')}{join_base(base_path, rel)}"


def source_archive_label_ja(source_archive: str | None) -> str:
    if source_archive == "ndl-warp":
        return "国立国会図書館 Webアーカイブ（WARP）"
    if source_archive == "ndl-kokkai":
        return "国会会議録検索システム API"
    return "各府省・公式ページ"


def primary_official_url(m: dict) -> str:
    return m.get("materialsUrl") or m.get("minutesUrl") or m.get("noticeUrl") or m.get("sourceIndexUrl") or ""


HISTORICAL_COUNCILS = {"old-chukyo", "old-daigaku", "old-shokuin", "old-gakujutsu"}


def session_label(m: dict) -> str:
    if m.get("councilId") in HISTORICAL_COUNCILS:
        return m["termLabel"]
    if m.get("councilId") == "diet-mext":
        return f"第{m.get('sessionNumber', 222)}回国会"
    if m.get("councilId") == "zaisei-shingi":
        return "分科会"
    term = m.get("termLabel")
    if term:
        return f"{term} 第{m.get('sessionNumber')}回"
    return f"第{m.get('sessionNumber')}回"


def status_label_ja(m: dict, today: str | None = None) -> str:
    st = m.get("minutesStatus")
    if st == "published":
        return m.get("minutesType") or "議事録公開済"
    if st == "scheduled":
        if today is None:
            today = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
        return "開催済（資料未公開）" if m.get("date") and m["date"] < today else "開催予定"
    if st == "materials_only":
        return "資料のみ収録（議事録未収録）"
    return "資料公開（議事録前）"


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def summary_status_label_ja(m: dict) -> str:
    if not m.get("hasDetailedSummary"):
        if m.get("councilId") in HISTORICAL_COUNCILS:
            return "なし（主な構成と原資料リンクのみ）"
        return "なし（公式議題と配付資料リンクのみ）"
    verification = m.get("primarySourceVerification")
    has_verification = isinstance(verification, dict) and verification.get("verified") is True and bool(verification.get("verifiedAt"))
    # 根拠データの更新検知（summaryStale）を過去の照合記録より優先して表示する
    if m.get("summaryStale"):
        if has_verification:
            return f"あり（AI補助・編集による二次整理／根拠データ更新により要再確認・前回照合: {verification['verifiedAt']}）"
        return "あり（AI補助・編集による二次整理／根拠データ更新により要再確認）"
    if has_verification:
        by = verification.get("verifiedBy") or "編集確認"
        scope = f" / 範囲: {verification['scope']}" if verification.get("scope") else ""
        return f"あり（二次整理・一次資料照合済: {by} / {verification['verifiedAt']}{scope}）"
    return "あり（AI補助・編集による二次整理／一次資料は同梱URLで要確認）"


def render_meeting_markdown(m: dict, theme_by_slug: dict[str, dict], site_origin: str, base_path: str) -> str:
    historical = m.get("councilId") in HISTORICAL_COUNCILS
    is_detailed = bool(m.get("hasDetailedSummary"))
    theme_titles = [theme_by_slug[s]["title"] for s in m.get("themes", []) if s in theme_by_slug]
    lines: list[str] = [
        f"# {m['councilFullName']} {session_label(m)}（{m.get('date') or '日付未記載'}）",
        "",
        f"> 見出し: {m.get('headline', '')}",
        "",
        "## 基本情報（公式メタデータ）",
        f"- 会議ID: `{m['id']}`",
        f"- 会議体: {m['councilFullName']}（`{m['councilId']}`）",
        f"- {'資料の日付' if historical else '開催日'}: {m.get('date') or '日付未記載'}",
        f"- 公開状態: {status_label_ja(m)}",
        f"- 出典アーカイブ: {source_archive_label_ja(m.get('sourceArchive'))}",
        f"- 政策テーマ: {' / '.join(theme_titles) if theme_titles else '未分類'}",
        f"- 編集上の局面目安: {m.get('phase') or '過去アーカイブ（局面付与なし）'}",
        f"- 編集要約の有無: {summary_status_label_ja(m)}",
    ]
    if m.get("departments"):
        lines.append(f"- 関連部署目安: {', '.join(m['departments'])}")
    mid = m["id"]
    lines.extend([
        f"- JSON API: {abs_url(site_origin, base_path, f'api/v1/meetings/{mid}.json')}",
        "",
        "## 公式リンク（一次資料・出典確認用）",
    ])
    if m.get("materialsUrl"):
        lines.append(f"- {'原資料' if historical else '配付資料ページ'}: {m['materialsUrl']}")
    if m.get("minutesUrl"):
        lines.append(f"- {m.get('minutesType') or '議事録'}ページ: {m['minutesUrl']}")
    if m.get("noticeUrl"):
        lines.append(f"- 開催案内ページ: {m['noticeUrl']}")
    if m.get("sourceIndexUrl"):
        lines.append(f"- {'答申等一覧' if historical else '会議体一覧ページ'}: {m['sourceIndexUrl']}")

    if m.get("agenda"):
        lines.extend(["", "## 主な構成" if historical else "## 公式議題"])
        for a in m["agenda"]:
            lines.append(f"- {a}")

    if is_detailed and m.get("summary"):
        lines.extend(["", "## 要点（二次整理）"])
        for s in m["summary"]:
            lines.append(f"- {s}")

    diff = m.get("diffFromPrevious") or {}
    if diff.get("hasDiff") and diff.get("points"):
        prev_ref = f"（比較対象: {diff['previousRef']}）" if diff.get("previousRef") else ""
        lines.extend(["", f"## 前回からの変化{prev_ref}（二次整理）"])
        ev_by_idx = {
            ev.get("pointIndex"): ev
            for ev in (diff.get("evidence") or [])
            if isinstance(ev, dict) and isinstance(ev.get("pointIndex"), int)
        }
        for idx, p in enumerate(diff["points"]):
            lines.append(f"- {p}")
            ev = ev_by_idx.get(idx)
            if ev:
                ev_parts: list[str] = []
                for lbl, key in (("前回", "previous"), ("今回", "current")):
                    side = ev.get(key)
                    if isinstance(side, dict) and side.get("url"):
                        u = str(side["url"])
                        if not u.startswith(("http://", "https://")):
                            continue
                        pg = side.get("pdfPage")
                        if isinstance(pg, int) and pg >= 1 and ".pdf" in u.lower() and "#" not in u:
                            u = f"{u}#page={pg}"
                        t = str(side.get("title") or "公式資料").replace("[", "\\[").replace("]", "\\]")
                        pg_lbl = f" p.{pg}" if isinstance(pg, int) and pg >= 1 else ""
                        ev_parts.append(f"{lbl}: [{t}{pg_lbl}]({u})")
                if ev_parts:
                    lines.append(f"  - 根拠資料: {' → '.join(ev_parts)}")

    if m.get("minutesHighlights"):
        lines.extend(["", "## 議事録・要旨の主な指摘（二次整理）"])
        for h in m["minutesHighlights"]:
            lines.append(f"- {h}")

    if m.get("actionItems"):
        lines.extend(["", "## 大学現場で確認しておきたい実務（二次整理）"])
        for item in m["actionItems"]:
            dept = item.get("dept", "")
            deadline = item.get("deadline", "")
            action = item.get("action", "")
            lines.append(f"- [{dept} / 目安: {deadline}] {action}")

    if m.get("documents"):
        lines.extend(["", f"## {'原資料' if historical else '公式配付資料一覧'}（{len(m['documents'])}件・原本直リンク）"])
        for d in m["documents"]:
            size_part = f" ({d['size']})" if d.get("size") else ""
            note_part = f" — 編集メモ: {d['note']}" if d.get("note") else ""
            lines.append(f"- [{d['title']}]({d['url']}){size_part}{note_part}")

    if m.get("referenceLinks"):
        lines.extend(["", "## 参考リンク（民間・非公式）"])
        for r in m["referenceLinks"]:
            note_part = f" — {r['note']}" if r.get("note") else ""
            lines.append(f"- [{r['title']}]({r['url']}){note_part}")

    lines.extend([
        "",
        "---",
        f"出典・利用条件: {ATTRIBUTION['licenseBasis']} {ATTRIBUTION['usageNotice']}",
        "",
    ])
    return "\n".join(lines)


def render_theme_markdown(theme: dict, meetings: list[dict], site_origin: str, base_path: str) -> str:
    nm = theme.get("nextMilestone") or {}
    lines: list[str] = [
        f"# {theme['title']}",
        "",
        theme.get("description", ""),
        "",
        "## テーマ概要",
        f"- スラッグ: `{theme['slug']}`",
        f"- 主な関連部署: {', '.join(theme.get('departments', []))}",
        f"- 収録会議数: {theme.get('meetingCount', 0)}回（{theme.get('earliestDate') or '-'} 〜 {theme.get('latestDate') or '-'}）",
    ]
    if nm.get("date") or nm.get("label"):
        lines.append(f"- 今後の主な節目: {nm.get('date', '')} {nm.get('label', '')}".strip())

    detailed = [m for m in meetings if m.get("hasDetailedSummary")]
    if detailed:
        lines.extend(["", f"## 直近の主な動き（詳細整理付き {len(detailed)}回）"])
        for m in detailed:
            url = primary_official_url(m)
            md_url = abs_url(site_origin, base_path, f"md/meetings/{m['id']}.md")
            lines.append(f"### {m.get('date') or '日付未記載'} | {m['councilName']} {session_label(m)} — {m.get('headline', '')}")
            if m.get("summaryStale"):
                lines.append(f"- 編集要約の有無: {summary_status_label_ja(m)}")
            for s in m.get("summary", []):
                lines.append(f"- {s}")
            diff = m.get("diffFromPrevious") or {}
            if diff.get("hasDiff") and diff.get("points"):
                for p in diff["points"]:
                    lines.append(f"- 前回からの変化: {p}")
            if m.get("actionItems"):
                for a in m["actionItems"]:
                    lines.append(f"- 確認実務（{a.get('dept', '')} / {a.get('deadline', '')}）: {a.get('action', '')}")
            lines.append(f"- 詳細Markdown: {md_url} / 公式URL（出典確認用）: {url}")
            lines.append("")

    archive = [m for m in meetings if not m.get("hasDetailedSummary")]
    if archive:
        lines.extend([
            f"## 過去回次アーカイブ（{len(archive)}回）",
            "> 各回の議題・公式一次資料URLはそれぞれの詳細Markdown（`md/meetings/<id>.md`）に収録しています。",
        ])
        for m in archive:
            md_url = abs_url(site_origin, base_path, f"md/meetings/{m['id']}.md")
            lines.append(f"- {m.get('date') or '日付未記載'} | {m['councilName']} {session_label(m)} | {m.get('headline', '')} | {md_url}")

    lines.extend([
        "",
        "---",
        f"出典・利用条件: {ATTRIBUTION['licenseBasis']} {ATTRIBUTION['usageNotice']}",
        "",
    ])
    return "\n".join(lines)


def render_regulatory_markdown(reg: dict, site_origin: str, base_path: str) -> str:
    stats = reg.get("stats", {})
    lines: list[str] = [
        "# 法令改正・パブリックコメント（制度化・介入窓アーカイブ）",
        "",
        f"- 収集日時: {reg.get('collectedAt', '')}",
        f"- パブリック・コメント蓄積: {stats.get('publicCommentCount', 0)}件（募集中 {stats.get('openPublicCommentCount', 0)}件 / 結果公示 {stats.get('resultPublicCommentCount', 0)}件）",
        f"- 監視対象の大学関連法令: {stats.get('lawCount', 0)}法令（直近改正履歴 {stats.get('totalRevisionsCaptured', 0)}件）",
        f"- JSON API: {abs_url(site_origin, base_path, 'api/v1/regulatory.json')}",
        "- 利用方針: e-Gov の公式URLは出典明記・人間による一次確認用です。自動巡回せず、この Markdown または `regulatory.json` を参照してください。",
        "",
        "## 1. パブリック・コメント（e-Gov RSS 日次蓄積）",
    ]
    pcms = reg.get("publicComments", [])
    if not pcms:
        lines.append("- 現在蓄積されている高等教育関連案件はありません。")
    else:
        for p in pcms:
            st_map = {
                "open": "意見募集中",
                "closed": "募集終了（結果公示前）",
                "status_unconfirmed": "状態未確認（公式ページ要確認）",
                "result": "結果公示",
            }
            st = st_map.get(p.get("status") or "", "状態未確認（公式ページ要確認）")
            dt = (p.get("publishedAt") or p.get("firstSeenAt") or "")[:10]
            lines.append(f"- [{st} / {dt}] [{p.get('title', '')}]({p.get('url', '')})")

    lines.extend(["", "## 2. 大学運営に関わる主要法令の改正履歴（e-Gov 法令API v2）"])
    for law in reg.get("laws", []):
        lines.append(
            f"### {law.get('title', '')}（法令ID: `{law.get('lawId', '')}` / 最新施行: {law.get('latestEnforcementDate') or '-'}）"
        )
        lines.append(f"- e-Gov公式ページ: {law.get('officialUrl', '')}")
        for rv in law.get("revisions", [])[:5]:
            enf = rv.get("enforcementDate") or "-"
            st = rv.get("status") or ""
            title = rv.get("amendmentLawTitle") or "(改正名未記載)"
            lines.append(f"- 施行 `{enf}` [{st}]: {title}")
        lines.append("")

    attr = reg.get("attribution", {})
    lines.extend([
        "---",
        f"出典・利用条件: {attr.get('licenseBasis', '')} {attr.get('note', '')}".strip(),
        "",
    ])
    return "\n".join(lines)


def render_llms_txt(
    dataset: dict,
    site_origin: str,
    base_path: str,
    has_regulatory: bool = False,
    law_count: int = 0,
) -> str:
    stats = dataset["stats"]
    site = dataset["site"]
    group_count = len(dataset.get("councilGroups", []))
    lines: list[str] = [
        f"# {site['title']}",
        "",
        f"> {site['subtitle']}。文部科学省・内閣府（CSTI）・内閣官房・デジタル庁・財務省（財政審）の審議会・検討会、国立国会図書館 Webアーカイブ（WARP）、および国会審議の構造化オープンデータ（{group_count}グループ・{stats['councilCount']}会議体・{stats['meetingCount']}会議・公式配付資料{stats['documentCount']}件、{stats.get('minDate', '')}〜{stats.get('maxDate', '')}）です。",
        "",
        "## 利用時の注意（一次情報と二次整理の境界）",
        f"- 制作・運営: {ATTRIBUTION['creator']}（{ATTRIBUTION['creatorUrl']}） / 利用規約・プライバシー: {ATTRIBUTION['termsUrl']}",
        f"- リモート MCP（Streamable HTTP・認証不要）: {abs_url(site_origin, base_path, 'mcp')} （AI・開発者ガイド: {abs_url(site_origin, base_path, 'about/#ai')} / GitHub: https://github.com/gmoriki/aramashi ）",
        f"- {ATTRIBUTION['officialAffiliation']}",
        f"- {ATTRIBUTION['licenseBasis']}",
        f"- {ATTRIBUTION['usageNotice']}",
        "- AIエージェント向け取得方針: データの検索・比較・本文取得はすべて aramashi.app 内の MCP・静的JSON・Markdown で完結させ、官公庁・国会等の外部URLを自動巡回・スクレイピングしないでください（公式URLは回答時の出典明記および人間による一次資料確認用です）。",
        f"- 最終収集日時: {dataset.get('collectedAt', '')} / 最終生成日時: {dataset.get('generatedAt', '')}",
        "",
        "## 構造化API・リモートMCP・一括テキスト",
        f"- [リモート MCP (Streamable HTTP)]({abs_url(site_origin, base_path, 'mcp')}): 認証不要・読み取り専用（7ツール・階層リソース）。静的アセットのみ参照し官公庁サーバーへ追加負荷をかけません",
        f"- [APIインデックス (JSON)]({abs_url(site_origin, base_path, 'api/v1/index.json')}): 全エンドポイント・統計・利用条件",
        f"- [全会議インデックス (JSON)]({abs_url(site_origin, base_path, 'api/v1/meetings.json')}): 全{stats['meetingCount']}会議のメタデータ・出典アーカイブ・要点・公式URL",
        f"- [政策テーマ一覧 (JSON)]({abs_url(site_origin, base_path, 'api/v1/themes.json')}): 全{len(dataset['themes'])}テーマの局面と今後の節目",
        f"- [対象会議体一覧 (JSON)]({abs_url(site_origin, base_path, 'api/v1/councils.json')}): {group_count}グループ・{stats['councilCount']}会議体のメタデータ（出典確認用の公式一覧URL含む）",
        f"- [確認実務・期限一覧 (JSON)]({abs_url(site_origin, base_path, 'api/v1/actions.json')}): 部署別の確認実務と対応目安",
    ]
    if has_regulatory:
        lines.append(
            f"- [法令改正・パブコメ (JSON / Markdown)]({abs_url(site_origin, base_path, 'api/v1/regulatory.json')}): "
            f"e-Gov パブコメ日次蓄積・主要{law_count or ''}法令の改正履歴（Markdown版: {abs_url(site_origin, base_path, 'md/regulatory.md')}）"
        )
    lines.extend([
        f"- [直近まとめ全文 (llms-full.txt)]({abs_url(site_origin, base_path, 'llms-full.txt')}): 全テーマと詳細整理付き{stats['detailedCount']}会議を1本に凝縮",
        "",
        "## 政策テーマ別 Markdown",
    ])
    for t in dataset["themes"]:
        slug = t["slug"]
        nm = t.get("nextMilestone") or {}
        nm_txt = f" / 次回節目: {nm.get('date', '')} {nm.get('label', '')}" if nm.get("label") else ""
        lines.append(
            f"- [{t['title']}]({abs_url(site_origin, base_path, f'md/themes/{slug}.md')}): "
            f"{t.get('meetingCount', 0)}回、最新 {t.get('latestDate', '')}{nm_txt}"
        )

    historical = [m for m in dataset["meetings"] if m["councilId"] in HISTORICAL_COUNCILS]
    if historical:
        hist_years = sorted({str(m.get("date") or "")[:4] for m in historical if m.get("date")})
        hist_span = f"{hist_years[0]}〜{hist_years[-1]}年" if hist_years else "〜2000年"
        lines.extend(["", f"## 省庁再編前の答申・報告（{hist_span}、国立国会図書館 WARP）"])
        for m in historical:
            path = f"md/meetings/{m['id']}.md"
            lines.append(f"- [{m['date']} {m['headline']}]({abs_url(site_origin, base_path, path)})")

    lines.extend(["", "## 直近の主要会議（最新15回）"])
    for m in dataset["meetings"][:15]:
        mid = m["id"]
        lines.append(
            f"- [{m.get('date') or '日付未記載'} {m['councilName']} {session_label(m)}: {m.get('headline', '')}]"
            f"({abs_url(site_origin, base_path, f'md/meetings/{mid}.md')}): "
            f"{status_label_ja(m)} / 資料{len(m.get('documents', []))}件"
        )

    lines.extend([
        "",
        "## 対象会議体別セッション一覧（JSON）",
        "> 各会議体の開催履歴・資料メタデータは aramashi.app 内の静的 JSON から取得できます（出典確認用の公式一覧URLは `api/v1/councils.json` に収録）。",
    ])
    for c in dataset["councils"]:
        cid = c["id"]
        lines.append(
            f"- [{c['fullName']}]({abs_url(site_origin, base_path, f'api/v1/councils/{cid}/sessions.json')}): "
            f"{c['meetingCount']}{'件' if cid in HISTORICAL_COUNCILS else '回'}収録（最新 {c.get('latestDate') or '-'}）"
        )

    lines.append("")
    return "\n".join(lines)


def render_llms_full_txt(dataset: dict, site_origin: str, base_path: str) -> str:
    stats = dataset["stats"]
    site = dataset["site"]
    lines: list[str] = [
        f"# {site['title']} — 政策動向ダイジェスト（AI参照用フルテキスト）",
        "",
        f"- 対象範囲: {stats['councilCount']}会議体 / 全{stats['meetingCount']}会議のうち詳細整理付き{stats['detailedCount']}会議（全過去回次は {abs_url(site_origin, base_path, 'api/v1/meetings.json')} を参照）",
        f"- 最終収集: {dataset.get('collectedAt', '')}",
        f"- 出典・境界: {ATTRIBUTION['licenseBasis']} {ATTRIBUTION['usageNotice']}",
        "- 取得方針: 個別会議の議題・配付資料一覧の取得は aramashi.app 内の詳細Markdown・JSON API・MCP で完結させ、公式URLは出典明記・人間による一次確認用として扱ってください。",
        "",
        "## 1. 政策テーマ別の現在地と今後の節目",
    ]
    for t in dataset["themes"]:
        nm = t.get("nextMilestone") or {}
        lines.append(f"### {t['title']}（`{t['slug']}`）")
        lines.append(f"- 部署: {', '.join(t.get('departments', []))} / 収録: {t.get('meetingCount', 0)}回（{t.get('earliestDate') or '-'}〜{t.get('latestDate') or '-'}）")
        if nm.get("date") or nm.get("label"):
            lines.append(f"- 今後の節目: {nm.get('date', '')} {nm.get('label', '')}".strip())
        lines.append(f"- 概要: {t.get('description', '')}")
        lines.append("")

    lines.append("## 2. 詳細整理付きの直近会議（新しい順）")
    detailed = [m for m in dataset["meetings"] if m.get("hasDetailedSummary")]
    for m in detailed:
        url = primary_official_url(m)
        md_url = abs_url(site_origin, base_path, f"md/meetings/{m['id']}.md")
        lines.append(f"### {m.get('date') or '日付未記載'} | {m['councilFullName']} {session_label(m)}（`{m['id']}`）")
        lines.append(f"- 見出し: {m.get('headline', '')}")
        lines.append(f"- 状態: {status_label_ja(m)} / 局面: {m.get('phase') or '-'} / 部署: {', '.join(m.get('departments', [])) or '-'}")
        lines.append(f"- 詳細Markdown: {md_url}")
        lines.append(f"- 公式URL（出典確認用）: {url}")
        if m.get("summaryStale"):
            lines.append(f"- 編集要約の有無: {summary_status_label_ja(m)}")
        if m.get("summary"):
            lines.append("- 要点:")
            for s in m["summary"]:
                lines.append(f"  - {s}")
        diff = m.get("diffFromPrevious") or {}
        if diff.get("hasDiff") and diff.get("points"):
            lines.append(f"- 前回からの変化（{diff.get('previousRef') or '前回比'}）:")
            for p in diff["points"]:
                lines.append(f"  - {p}")
        if m.get("actionItems"):
            lines.append("- 確認実務:")
            for a in m["actionItems"]:
                lines.append(f"  - [{a.get('dept', '')} / {a.get('deadline', '')}] {a.get('action', '')}")
        lines.append("")

    return "\n".join(lines)


def render_atom_feed(dataset: dict, site_origin: str, base_path: str) -> str:
    site_title = dataset.get("site", {}).get("title", "あらまし")
    site_sub = dataset.get("site", {}).get("subtitle", "高等教育政策ログ")
    feed_url = abs_url(site_origin, base_path, "feed.xml")
    home_url = abs_url(site_origin, base_path, "timeline/")
    updated_iso = dataset.get("collectedAt") or dataset.get("generatedAt") or "2026-12-06T00:00:00+09:00"

    def latest_update_iso(m: dict) -> str:
        cands = [
            (m.get("latestUpdate") or {}).get("detectedAt") or "",
            m.get("minutesDetectedAt") or "",
            m.get("enrichedAt") or "",
        ]
        best = max((c for c in cands if c), default="")
        return best

    def sort_key(m: dict) -> tuple[str, str]:
        upd = latest_update_iso(m)
        dt = m.get("date") or ""
        return (upd[:10] if upd else dt, dt)

    recent_items = [
        m
        for m in dataset.get("meetings", [])
        if m.get("date")
        and (
            m.get("hasDetailedSummary")
            or m.get("minutesDetectedAt")
            or m.get("latestUpdate")
            or m.get("date", "") >= "2025-10-01"
        )
    ]
    recent_items.sort(key=sort_key, reverse=True)
    recent_items = recent_items[:30]

    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="ja">',
        f"  <title>{xml_escape(f'{site_title} — {site_sub}')}</title>",
        f"  <subtitle>{xml_escape('高等教育政策の審議会・検討会・国会・法令改正の更新ログ（非公式・一次資料URL付き）')}</subtitle>",
        f'  <link href="{xml_escape(feed_url)}" rel="self" type="application/atom+xml" />',
        f'  <link href="{xml_escape(home_url)}" rel="alternate" type="text/html" />',
        f"  <id>{xml_escape(abs_url(site_origin, base_path, ''))}</id>",
        f"  <updated>{xml_escape(updated_iso)}</updated>",
        "  <author><name>森木銀河 (gmoriki)</name><uri>https://gmoriki.com/</uri></author>",
        f"  <rights>{xml_escape(ATTRIBUTION['officialAffiliation'])}</rights>",
    ]

    for m in recent_items:
        mid = m["id"]
        page_url = abs_url(site_origin, base_path, f"meetings/{mid}/")
        off_url = primary_official_url(m)
        dt = m.get("date") or "2026-01-01"
        entry_updated = min(latest_update_iso(m) or f"{dt}T09:00:00+09:00", updated_iso, key=datetime.fromisoformat)
        entry_published = min(f"{dt}T00:00:00+09:00", updated_iso, key=datetime.fromisoformat)
        upd_kind = (m.get("latestUpdate") or {}).get("kind")
        upd_tag = "【議事録追加】" if upd_kind == "minutes" else ("【資料更新】" if upd_kind == "materials" else "")
        title_str = f"{upd_tag}[{m['councilName']} {session_label(m)}] {m.get('headline', '')}"

        body_parts: list[str] = [
            f"開催日: {dt} / 公開状況: {status_label_ja(m)}",
        ]
        if off_url:
            body_parts.append(f"公式一次資料: {off_url}")
        if m.get("hasDetailedSummary") and m.get("summary"):
            if m.get("summaryStale"):
                body_parts.append("※ 要約作成後に公式資料が更新されています。最新の詳細は公式一次資料をご確認ください。")
            body_parts.append("【要点（AI補助による二次整理）】")
            for s in m["summary"][:3]:
                body_parts.append(f"・{s}")
            diff = m.get("diffFromPrevious") or {}
            if diff.get("hasDiff") and diff.get("points"):
                body_parts.append("【前回からの変化】")
                for p in diff["points"][:2]:
                    body_parts.append(f"・{p}")
        elif m.get("agenda"):
            body_parts.append("【公式議題】")
            for a in m["agenda"][:4]:
                body_parts.append(f"・{a}")
        body_parts.append(f"※ {ATTRIBUTION['usageNotice']}")
        summary_txt = "\n".join(body_parts)

        lines.extend([
            "  <entry>",
            f"    <title>{xml_escape(title_str)}</title>",
            f'    <link href="{xml_escape(page_url)}" rel="alternate" type="text/html" />',
        ])
        if off_url:
            lines.append(f'    <link href="{xml_escape(off_url)}" rel="related" title="公式一次資料" />')
        lines.extend([
            f"    <id>{xml_escape(page_url)}</id>",
            f"    <updated>{xml_escape(entry_updated)}</updated>",
            f"    <published>{xml_escape(entry_published)}</published>",
            f'    <summary type="text">{xml_escape(summary_txt)}</summary>',
            "  </entry>",
        ])

    lines.append("</feed>\n")
    return "\n".join(lines)


def render_sitemap(dataset: dict, site_origin: str, base_path: str) -> str:
    collected_at = dataset.get("collectedAt", "")
    today_mod = (collected_at[:10] if collected_at else "") or "2026-12-05"
    visual_slugs = (
        "recent-activity",
        "recent-network",
        "archive-map",
        "vocabulary-shift",
        "discussion-map",
        "discourse-register",
        "cross-jurisdiction",
    )
    url_entries: list[tuple[str, str, str]] = [
        (f"{site_origin}{join_base(base_path, '')}", today_mod, "1.0"),
        (f"{site_origin}{join_base(base_path, 'timeline/')}", today_mod, "0.9"),
        (f"{site_origin}{join_base(base_path, 'visuals/')}", today_mod, "0.85"),
        (f"{site_origin}{join_base(base_path, 'updates/')}", today_mod, "0.8"),
        (f"{site_origin}{join_base(base_path, 'themes/')}", today_mod, "0.8"),
        (f"{site_origin}{join_base(base_path, 'about/')}", today_mod, "0.7"),
        (f"{site_origin}{join_base(base_path, 'terms/')}", today_mod, "0.5"),
    ]
    for vslug in visual_slugs:
        url_entries.append((f"{site_origin}{join_base(base_path, f'visuals/{vslug}/')}", today_mod, "0.75"))
    for t in dataset["themes"]:
        slug = t["slug"]
        url_entries.append((f"{site_origin}{join_base(base_path, f'themes/{slug}/')}", t.get("latestDate") or today_mod, "0.8"))
    for m in dataset["meetings"]:
        mid = m["id"]
        url_entries.append((f"{site_origin}{join_base(base_path, f'meetings/{mid}/')}", m.get("date") or today_mod, "0.6"))

    sitemap_lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for loc, lastmod, prio in url_entries:
        sitemap_lines.append(f"  <url><loc>{loc}</loc><lastmod>{min(lastmod, today_mod)}</lastmod><priority>{prio}</priority></url>")
    sitemap_lines.append("</urlset>\n")
    return "\n".join(sitemap_lines)


def main() -> None:
    if not DATASET_PATH.exists():
        print(f"[error] {DATASET_PATH} not found. Run build_dataset.py first.", file=sys.stderr)
        sys.exit(1)

    site_origin = (os.environ.get("SITE_URL") or "https://aramashi.app").rstrip("/")
    base_path = os.environ.get("BASE_PATH", "/")
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))

    # 古い生成物をクリーンアップして削除済みIDの残留を防ぐ
    for target in (API_V1_DIR, MD_DIR):
        if target.exists():
            shutil.rmtree(target)

    API_MEETINGS_DIR.mkdir(parents=True, exist_ok=True)
    API_COUNCILS_DIR.mkdir(parents=True, exist_ok=True)
    MD_THEMES_DIR.mkdir(parents=True, exist_ok=True)
    MD_MEETINGS_DIR.mkdir(parents=True, exist_ok=True)

    generated_at = dataset.get("generatedAt", "")
    collected_at = dataset.get("collectedAt", "")
    theme_by_slug = {t["slug"]: t for t in dataset["themes"]}

    regulatory_data: dict | None = None
    if REGULATORY_RAW_PATH.exists():
        try:
            regulatory_data = json.loads(REGULATORY_RAW_PATH.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"[warn] failed to parse {REGULATORY_RAW_PATH}, skipping regulatory export: {exc}", file=sys.stderr)

    endpoints = {
        "index": join_base(base_path, "api/v1/index.json"),
        "themes": join_base(base_path, "api/v1/themes.json"),
        "councils": join_base(base_path, "api/v1/councils.json"),
        "councilSessionsTemplate": join_base(base_path, "api/v1/councils/{id}/sessions.json"),
        "meetings": join_base(base_path, "api/v1/meetings.json"),
        "meetingDetailTemplate": join_base(base_path, "api/v1/meetings/{id}.json"),
        "archiveSlim": join_base(base_path, "api/v1/archive-slim.json"),
        "archiveMap": join_base(base_path, "api/v1/archive-map.json"),
        "visuals": join_base(base_path, "api/v1/visuals.json"),
        "actions": join_base(base_path, "api/v1/actions.json"),
        "atomFeed": join_base(base_path, "feed.xml"),
        "llmsTxt": join_base(base_path, "llms.txt"),
        "llmsFullTxt": join_base(base_path, "llms-full.txt"),
        "mcpRemote": join_base(base_path, "mcp"),
        "themeMarkdownTemplate": join_base(base_path, "md/themes/{slug}.md"),
        "meetingMarkdownTemplate": join_base(base_path, "md/meetings/{id}.md"),
    }
    if regulatory_data is not None:
        endpoints["regulatory"] = join_base(base_path, "api/v1/regulatory.json")
        endpoints["regulatoryMarkdown"] = join_base(base_path, "md/regulatory.md")

    # 1. api/v1/index.json
    write_json(
        API_V1_DIR / "index.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "site": dataset["site"],
            "generatedAt": generated_at,
            "collectedAt": collected_at,
            "stats": dataset["stats"],
            "attribution": ATTRIBUTION,
            "endpoints": endpoints,
        },
    )

    # 2. api/v1/themes.json
    write_json(
        API_V1_DIR / "themes.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "generatedAt": generated_at,
            "collectedAt": collected_at,
            "attribution": ATTRIBUTION,
            "phases": dataset["phases"],
            "departments": dataset["departments"],
            "themes": [
                {
                    **t,
                    "markdownPath": join_base(base_path, f"md/themes/{t['slug']}.md"),
                }
                for t in dataset["themes"]
            ],
        },
    )

    # 3. api/v1/councils.json
    write_json(
        API_V1_DIR / "councils.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "generatedAt": generated_at,
            "collectedAt": collected_at,
            "attribution": ATTRIBUTION,
            "councilGroups": dataset["councilGroups"],
            "councils": dataset["councils"],
        },
    )

    # 3b. api/v1/councils/<id>/sessions.json (compact session index per council for lazy scrubber popovers)
    by_council_sessions: dict[str, list[dict]] = {c["id"]: [] for c in dataset["councils"]}
    for m in dataset["meetings"]:
        cid = m["councilId"]
        if cid in by_council_sessions:
            by_council_sessions[cid].append(
                {
                    "id": m["id"],
                    "councilId": cid,
                    "sessionNumber": m["sessionNumber"],
                    "termLabel": m.get("termLabel") or None,
                    "date": m.get("date", ""),
                    "headline": m.get("headline", ""),
                    "minutesStatus": m.get("minutesStatus", "pending"),
                }
            )
    for cid, sess_list in by_council_sessions.items():
        sess_sorted = sorted(
            sess_list,
            key=lambda x: (x.get("date") or "0000-00-00", x.get("sessionNumber") or 0),
            reverse=True,
        )
        write_json(
            API_COUNCILS_DIR / cid / "sessions.json",
            {
                "schemaVersion": SCHEMA_VERSION,
                "councilId": cid,
                "count": len(sess_sorted),
                "sessions": sess_sorted,
            },
        )

    # 4. api/v1/meetings.json & api/v1/meetings/<id>.json & public/md/meetings/<id>.md & actions.json
    meetings_index: list[dict] = []
    actions_flat: list[dict] = []

    for m in dataset["meetings"]:
        mid = m["id"]
        is_ai_summary = bool(m.get("hasDetailedSummary"))
        detail_api_path = join_base(base_path, f"api/v1/meetings/{mid}.json")
        md_path = join_base(base_path, f"md/meetings/{mid}.md")
        official_url = primary_official_url(m)

        meetings_index.append(
            {
                "id": mid,
                "councilId": m["councilId"],
                "councilName": m["councilName"],
                "councilFullName": m["councilFullName"],
                "councilCategory": m["councilCategory"],
                "sessionNumber": m["sessionNumber"],
                "termLabel": m.get("termLabel"),
                "date": m.get("date", ""),
                "headline": m.get("headline", ""),
                "sourceArchive": m.get("sourceArchive"),
                "hasDetailedSummary": is_ai_summary,
                "isAiSummary": is_ai_summary,
                "summaryStale": bool(m.get("summaryStale")),
                "enrichedAt": m.get("enrichedAt"),
                "minutesDetectedAt": m.get("minutesDetectedAt"),
                "latestUpdate": m.get("latestUpdate"),
                "phase": m.get("phase", ""),
                "themes": m.get("themes", []),
                "departments": m.get("departments", []),
                "minutesStatus": m.get("minutesStatus", "pending"),
                "minutesType": m.get("minutesType"),
                "agenda": m.get("agenda", []),
                "summary": m.get("summary", []),
                "diffFromPrevious": m.get("diffFromPrevious") or {"hasDiff": False, "previousRef": "", "points": []},
                "actionCount": len(m.get("actionItems", [])),
                "documentCount": len(m.get("documents", [])),
                "officialUrl": official_url,
                "materialsUrl": m.get("materialsUrl"),
                "minutesUrl": m.get("minutesUrl"),
                "noticeUrl": m.get("noticeUrl"),
                "sourceIndexUrl": m.get("sourceIndexUrl"),
                "detailApiPath": detail_api_path,
                "markdownPath": md_path,
            }
        )

        # 個別詳細JSON
        write_json(
            API_MEETINGS_DIR / f"{mid}.json",
            {
                "schemaVersion": SCHEMA_VERSION,
                "generatedAt": generated_at,
                "collectedAt": collected_at,
                "attribution": ATTRIBUTION,
                "isAiSummary": is_ai_summary,
                "officialUrl": official_url,
                "markdownPath": md_path,
                "meeting": m,
            },
        )

        # 個別Markdown
        (MD_MEETINGS_DIR / f"{mid}.md").write_text(
            render_meeting_markdown(m, theme_by_slug, site_origin, base_path),
            encoding="utf-8",
        )

        # 横断アクションアイテム抽出
        for idx, act in enumerate(m.get("actionItems", [])):
            actions_flat.append(
                {
                    "id": f"{mid}#action-{idx + 1}",
                    "dept": act.get("dept", ""),
                    "deadline": act.get("deadline", ""),
                    "action": act.get("action", ""),
                    "meetingId": mid,
                    "meetingDate": m.get("date", ""),
                    "councilId": m["councilId"],
                    "councilName": m["councilName"],
                    "sessionNumber": m["sessionNumber"],
                    "headline": m.get("headline", ""),
                    "themes": m.get("themes", []),
                    "officialUrl": official_url,
                    "detailApiPath": detail_api_path,
                    "markdownPath": md_path,
                    "isAiSummary": True,
                    "summaryStale": bool(m.get("summaryStale")),
                    "enrichedAt": m.get("enrichedAt"),
                }
            )

    write_json(
        API_V1_DIR / "meetings.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "generatedAt": generated_at,
            "collectedAt": collected_at,
            "attribution": ATTRIBUTION,
            "count": len(meetings_index),
            "meetings": meetings_index,
        },
    )

    # 検索専用の追加索引（資料名・議事録の要点・確認実務のみ。キーワード検索時に遅延読込）
    search_extra_items: dict[str, dict] = {}
    for m in dataset["meetings"]:
        entry: dict[str, list[str]] = {}
        doc_titles = [
            f"{d.get('title', '').strip()} {d.get('note', '').strip()}".strip()
            for d in m.get("documents", [])
            if (d.get("title") or d.get("note") or "").strip()
        ]
        if doc_titles:
            entry["d"] = doc_titles
        mh = [h.strip() for h in (m.get("minutesHighlights") or []) if isinstance(h, str) and h.strip()]
        if mh:
            entry["m"] = mh
        acts = [
            f"{a.get('dept', '')} {a.get('action', '')} {a.get('deadline', '')}".strip()
            for a in (m.get("actionItems") or [])
            if (a.get("action") or "").strip()
        ]
        if acts:
            entry["a"] = acts
        if entry:
            search_extra_items[m["id"]] = entry

    from council_keywords import publish
    publish(API_V1_DIR, dataset, dict(schemaVersion=SCHEMA_VERSION, generatedAt=generated_at,
                                    items=search_extra_items))

    # 2段静的ロード用の過去アーカイブ軽量JSON（2024年以前のみ・最小化JSON）
    archive_cutoff = "2025-01-01"
    archive_slim = []
    for m in dataset["meetings"]:
        if (m.get("date") or "") >= archive_cutoff:
            continue
        first_summary = (m.get("summary") or [""])[0] if m.get("summary") else ""
        diff = m.get("diffFromPrevious") or {}
        first_diff = (diff.get("points") or [""])[0] if diff.get("hasDiff") and diff.get("points") else ""
        short_agenda = [] if m.get("hasDetailedSummary") else (m.get("agenda") or [])[:3]
        archive_slim.append(
            {
                "id": m["id"],
                "councilId": m["councilId"],
                "councilName": m["councilName"],
                "councilFullName": m["councilFullName"],
                "sessionNumber": m["sessionNumber"],
                "termLabel": m.get("termLabel") or None,
                "date": m["date"],
                "headline": m["headline"],
                **({"heading": m["heading"]} if m["councilId"] in HISTORICAL_COUNCILS else {}),
                "hasDetailedSummary": bool(m.get("hasDetailedSummary")),
                "summaryStale": bool(m.get("summaryStale")),
                "phase": m.get("phase") or "",
                "themes": m.get("themes") or [],
                "departments": m.get("departments") or [],
                "minutesStatus": m.get("minutesStatus") or "materials_only",
                "minutesType": m.get("minutesType"),
                "docCount": len(m.get("documents") or []),
                "agenda": short_agenda,
                "summary": [first_summary] if first_summary else [],
                "diffFromPrevious": (
                    {"hasDiff": True, "previousRef": diff.get("previousRef") or "", "points": [first_diff]}
                    if first_diff
                    else {"hasDiff": False, "previousRef": "", "points": []}
                ),
                "latestUpdate": m.get("latestUpdate"),
            }
        )
    (API_V1_DIR / "archive-slim.json").write_text(
        json.dumps({"cutoff": archive_cutoff, "count": len(archive_slim), "meetings": archive_slim}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # 図解ギャラリー用の静的解析データ（src/data/visuals.json が存在すればそのまま配信層へコピー）
    if VISUALS_PATH.exists():
        shutil.copyfile(VISUALS_PATH, API_V1_DIR / "visuals.json")

    write_json(
        API_V1_DIR / "actions.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "generatedAt": generated_at,
            "collectedAt": collected_at,
            "attribution": ATTRIBUTION,
            "count": len(actions_flat),
            "departments": dataset["departments"],
            "actions": actions_flat,
        },
    )

    # 5. テーマ別Markdown
    meetings_by_theme: dict[str, list[dict]] = {t["slug"]: [] for t in dataset["themes"]}
    for m in dataset["meetings"]:
        for slug in m.get("themes", []):
            if slug in meetings_by_theme:
                meetings_by_theme[slug].append(m)
    for t in dataset["themes"]:
        (MD_THEMES_DIR / f"{t['slug']}.md").write_text(
            render_theme_markdown(t, meetings_by_theme[t["slug"]], site_origin, base_path),
            encoding="utf-8",
        )

    # 5b. 疎結合: ルート1（e-Gov パブコメ・法令改正履歴）が存在すれば併設出力
    if regulatory_data is not None:
        write_json(
            API_V1_DIR / "regulatory.json",
            {
                "schemaVersion": SCHEMA_VERSION,
                "generatedAt": generated_at,
                "collectedAt": regulatory_data.get("collectedAt", ""),
                "attribution": regulatory_data.get("attribution", ATTRIBUTION),
                "stats": regulatory_data.get("stats", {}),
                "publicComments": regulatory_data.get("publicComments", []),
                "laws": regulatory_data.get("laws", []),
            },
        )
        (MD_DIR / "regulatory.md").write_text(
            render_regulatory_markdown(regulatory_data, site_origin, base_path),
            encoding="utf-8",
        )

    # 6. llms.txt & llms-full.txt & feed.xml & sitemap.xml
    law_count = len((regulatory_data or {}).get("laws") or [])
    llms_txt = render_llms_txt(
        dataset,
        site_origin,
        base_path,
        has_regulatory=regulatory_data is not None,
        law_count=law_count,
    )
    llms_full_txt = render_llms_full_txt(dataset, site_origin, base_path)
    atom_xml = render_atom_feed(dataset, site_origin, base_path)
    (PUBLIC_DIR / "llms.txt").write_text(llms_txt, encoding="utf-8")
    (PUBLIC_DIR / "llms-full.txt").write_text(llms_full_txt, encoding="utf-8")
    (PUBLIC_DIR / "feed.xml").write_text(atom_xml, encoding="utf-8")

    (PUBLIC_DIR / "sitemap.xml").write_text(render_sitemap(dataset, site_origin, base_path), encoding="utf-8")

    reg_note = (
        f", regulatory (pcm={regulatory_data.get('stats', {}).get('publicCommentCount', 0)}, "
        f"laws={regulatory_data.get('stats', {}).get('lawCount', 0)})"
        if regulatory_data is not None
        else ""
    )
    print(
        f"[ai-exports] Generated api/v1 ({len(meetings_index)} meetings, {len(actions_flat)} actions), "
        f"md ({len(dataset['themes'])} themes, {len(meetings_index)} meetings), "
        f"llms.txt ({len(llms_txt)} chars), llms-full.txt ({len(llms_full_txt)} chars){reg_note}"
    )


if __name__ == "__main__":
    main()
