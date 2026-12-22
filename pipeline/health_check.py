#!/usr/bin/env python3
"""
あらまし（daigaku-watch）の自動保守・健全性チェッカー。

普段は無音で動かし、異常・劣化を検知したときだけ CI（GitHub Actions）が
Issue を自動起票できるように、構造化レポート（JSON + Markdown）と終了コードを返す。

検査項目:
  1. dataset.json の存在・規模（急減・0件会議体の検知）
  2. 全会議の必須項目・公式URL妥当性
  3. 収集レポート（collect_report.json）・要約レポート（summarize_report.json）の失敗検知
  4. 静的AI配信層（public/api/v1/*, public/llms.txt, public/llms-full.txt, public/md/*）の整合性
  5. 禁止表現チェック（↗ 0件、ユーザー向け生成物内「コンソール」0件）
  6. 鮮度チェック（最新会議日・最終収集日からの長期停滞警告）
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
ENRICHED_SCHEMA_PATH = ROOT / "pipeline" / "enriched_schema.json"
DATASET_PATH = ROOT / "src" / "data" / "dataset.json"
CABINET_ARCHIVE_PATH = ROOT / "data" / "raw" / "cabinet_archive.json"
DIET_ARCHIVE_PATH = ROOT / "data" / "raw" / "diet_archive.json"
COLLECT_REPORT_PATH = ROOT / "data" / "raw" / "collect_report.json"
SUMMARIZE_REPORT_PATH = ROOT / "data" / "raw" / "summarize_report.json"
UNIVERSE_REPORT_PATH = ROOT / "data" / "raw" / "universe_report.json"
PUBLIC_DIR = ROOT / "public"
SRC_DIR = ROOT / "src"
DIST_DIR = ROOT / "dist"
OUT_JSON = ROOT / "data" / "health_report.json"
OUT_MD = ROOT / "data" / "health_report.md"

JST = timezone(timedelta(hours=9))

MIN_MEETINGS = 700
MIN_DETAILED = 35
MIN_DOCUMENTS = 7000
STALE_COLLECT_DAYS = 7
STALE_LATEST_MEETING_DAYS = 45
STALE_UNIVERSE_DAYS = 10


def report_age_days(timestamp: str, now: datetime) -> int:
    """収集時刻にオフセットがなければ、日本時間として経過日数を計算する。"""
    dt = datetime.fromisoformat(timestamp)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=JST)
    return (now - dt).days


def check_sources_schema_consistency(sources: dict, schema: dict) -> list[str]:
    """sources.json の会議体・グループ・部署・テーマ定義と enriched_schema.json の整合を検証する。"""
    errs: list[str] = []
    councils = sources.get("councils") or []
    groups = sources.get("councilGroups") or []
    themes = sources.get("themes") or []
    depts = sources.get("departments") or []

    council_map: dict[str, dict] = {}
    for c in councils:
        cid = c.get("id")
        if not cid:
            errs.append("sources.json に id が空の会議体があります")
            continue
        if cid in council_map:
            errs.append(f"sources.json の councils に重複IDがあります: {cid}")
        council_map[cid] = c

    group_map: dict[str, dict] = {}
    membership: dict[str, list[str]] = {}
    for g in groups:
        gid = g.get("id")
        if not gid:
            errs.append("sources.json の councilGroups に id が空の要素があります")
            continue
        if gid in group_map:
            errs.append(f"sources.json の councilGroups に重複IDがあります: {gid}")
        group_map[gid] = g
        seen_in_group: set[str] = set()
        for cid in g.get("councilIds") or []:
            if cid in seen_in_group:
                errs.append(f"councilGroups[{gid}].councilIds に重複があります: {cid}")
            seen_in_group.add(cid)
            membership.setdefault(cid, []).append(gid)
            if cid not in council_map:
                errs.append(f"councilGroups[{gid}].councilIds に未定義の会議体IDがあります: {cid}")

    theme_slugs = [t.get("slug") for t in themes if t.get("slug")]
    theme_slug_set = set(theme_slugs)

    for cid, c in council_map.items():
        gid = c.get("groupId")
        if gid not in group_map:
            errs.append(f"会議体 {cid} の groupId ({gid}) が councilGroups に存在しません")
        assigned = membership.get(cid, [])
        if not assigned:
            errs.append(f"会議体 {cid} がどの councilGroups[].councilIds にも属していません")
        elif len(assigned) > 1:
            errs.append(f"会議体 {cid} が複数の councilGroups に重複登録されています: {', '.join(assigned)}")
        elif gid and assigned[0] != gid:
            errs.append(f"会議体 {cid} の groupId ({gid}) と councilGroups 所属 ({assigned[0]}) が不一致です")
        if gid == "historical" and c.get("limit") != 0:
            errs.append(f"旧審議会 {cid} は日次収集除外のため limit=0 である必要があります (現在: {c.get('limit')})")
        for dt in c.get("defaultThemes") or []:
            if dt not in theme_slug_set:
                errs.append(f"会議体 {cid} の defaultThemes に未定義のテーマがあります: {dt}")

    props = schema.get("properties") or {}
    schema_depts = (((props.get("departments") or {}).get("items") or {}).get("enum")) or []
    schema_themes = (((props.get("themes") or {}).get("items") or {}).get("enum")) or []
    if depts != schema_depts:
        errs.append(
            f"sources.json の departments ({depts}) と enriched_schema.json ({schema_depts}) が不一致です"
        )
    if theme_slugs != schema_themes:
        errs.append(
            f"sources.json の themes ({theme_slugs}) と enriched_schema.json ({schema_themes}) が不一致です"
        )
    return errs


def is_valid_http_url(url: object) -> bool:
    return isinstance(url, str) and (url.startswith("https://") or url.startswith("http://"))


def scan_forbidden_text(paths: list[Path], needle: str) -> list[str]:
    hits: list[str] = []
    for p in paths:
        if not p.is_file():
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if needle in text:
            hits.append(str(p.relative_to(ROOT)))
    return hits


_CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_STYLE_BLOCK_RE = re.compile(r"<style\b[^>]*>(.*?)</style>", re.DOTALL | re.IGNORECASE)
_CSS_LEAF_BLOCK_RE = re.compile(r"\{([^{}]*)\}")
_CSS_DECL_PROP_RE = re.compile(r"(?:^|[;\n])\s*([a-zA-Z0-9_-]+)\s*:")
_VENDOR_PREFIX_RE = re.compile(r"^-(?:webkit|moz|ms|o)-(.+)$")
_WEBKIT_BACKDROP_RE = re.compile(r"(?<![a-zA-Z0-9_-])-webkit-backdrop-filter\s*:")
_STD_BACKDROP_RE = re.compile(r"(?<![a-zA-Z0-9_-])backdrop-filter\s*:")


def _extract_css_chunks(path: Path) -> list[str]:
    try:
        text = path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return []
    if path.suffix == ".css":
        return [text]
    if path.suffix == ".astro":
        return _STYLE_BLOCK_RE.findall(text)
    return []


def scan_css_vendor_prefix_order(paths: list[Path], root: Path = ROOT) -> list[str]:
    """同一CSSブロック内で標準プロパティの後にベンダー接頭辞版が書かれている逆順宣言を検出する。

    LightningCSS 等のミニファイアは backdrop-filter の後に -webkit-backdrop-filter が続くと
    標準プロパティを削除してしまい、Chromium/Firefox で描画が欠落する。
    """
    violations: list[str] = []
    for p in paths:
        if not p.is_file():
            continue
        try:
            rel = str(p.relative_to(root))
        except ValueError:
            rel = str(p)
        for chunk in _extract_css_chunks(p):
            cleaned = _CSS_COMMENT_RE.sub("", chunk)
            for block in _CSS_LEAF_BLOCK_RE.findall(cleaned):
                seen_standard: set[str] = set()
                for m in _CSS_DECL_PROP_RE.finditer(block):
                    prop = m.group(1).lower()
                    if prop.startswith("--"):
                        continue
                    vm = _VENDOR_PREFIX_RE.match(prop)
                    if vm:
                        std_prop = vm.group(1)
                        if std_prop in seen_standard:
                            violations.append(f"{rel} ({std_prop} の後に {prop})")
                    else:
                        seen_standard.add(prop)
    return violations


def scan_dist_css_stripped_standard_props(dist_dir: Path, root: Path = ROOT) -> list[str]:
    """ビルド済み CSS で -webkit-backdrop-filter のみ残り標準 backdrop-filter が欠落したルールを検出する。"""
    violations: list[str] = []
    if not dist_dir.exists():
        return violations
    for css_path in sorted(dist_dir.rglob("*.css")):
        if not css_path.is_file():
            continue
        try:
            text = css_path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        cleaned = _CSS_COMMENT_RE.sub("", text)
        for block in _CSS_LEAF_BLOCK_RE.findall(cleaned):
            if _WEBKIT_BACKDROP_RE.search(block) and not _STD_BACKDROP_RE.search(block):
                try:
                    rel = str(css_path.relative_to(root))
                except ValueError:
                    rel = str(css_path)
                violations.append(f"{rel} (-webkit-backdrop-filter のみで標準 backdrop-filter 欠落)")
                break
    return violations


MAX_HELD = 10


def _sample(name, values, limit=5):
    return ", ".join(sorted(values)[:limit])


def check_held(dataset, sample=_sample):
    held = [f"{h.get('id') or '(empty-id)'}({h['reason']})"
            for key in ("heldMeetings", "heldSummaries") for h in dataset.get(key, [])]
    if not held:
        return [], []
    msg = f"会議・要約の保留が{len(held)}件あります: {sample('held', held)}"
    return ([msg], []) if len(held) > MAX_HELD else ([], [msg])


def judge_forbidden_text(word, hits, dataset, where, sample=_sample):
    if not hits:
        return [], []
    if where == "dist/":
        key = "dist_arrows" if word == "↗" else "dist_console"
        kind = "禁止記号" if word == "↗" else "禁止語"
        msg = f"dist/ 内に{kind} '{word}' があります"
    else:
        key = "arrow_hits"
        msg = f"AI配信テキストに禁止記号 '{word}' が混入しています"
    msg += ": " + sample(key, hits)
    ids = [m["id"] for m in dataset.get("meetings", []) if word in json.dumps(m, ensure_ascii=False)]
    if ids:
        return [], [f"{msg}（会議データにも含まれます: {sample(key + '_meetings', ids)}）"]
    return [msg], []


def collect_report_warnings(report, sample=_sample):
    warnings = []
    refused = {entry["id"] for entry in report.get("refusedUrls", [])}
    if refused:
        warnings.append(f"公式以外のリンクを除いた会議があります: {sample('refusedUrls', refused)}")
    delisted = report.get("delistedMeetings", [])
    if delisted:
        warnings.append(f"公式の一覧に見当たらなくなった会議があります: {sample('delistedMeetings', delisted)}")
    return warnings


def report_fingerprint(errors, warnings, details) -> str:
    def normalize(message):
        message = re.sub(r"\d+\s*日(?=経過|間|更新)", "N日", message)
        return re.sub(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?", "<datetime>", message)

    payload = {
        "errors": sorted(map(normalize, errors)),
        "warnings": sorted(map(normalize, warnings)),
        "details": {key: sorted(map(normalize, values)) for key, values in details.items()},
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def main() -> None:
    strict = "--strict" in sys.argv
    check_dist = "--check-dist" in sys.argv
    errors: list[str] = []
    warnings: list[str] = []
    checks: dict[str, object] = {}

    details = {}

    def sample(name, values, limit=5):
        details[name] = sorted(values)
        return ", ".join(details[name][:limit])

    if check_dist and not DIST_DIR.is_dir():
        errors.append("dist/ が存在しません")
    if not (PUBLIC_DIR / "sitemap.xml").is_file():
        errors.append("public/sitemap.xml が存在しません")

    collect_errors = []
    for path in (CABINET_ARCHIVE_PATH, DIET_ARCHIVE_PATH):
        if path.exists():
            collect_errors.extend(json.loads(path.read_text(encoding="utf-8")).get("collectErrors", []))
    checks["collectErrors"] = collect_errors
    for entry in collect_errors:
        if not entry.get("auxiliary"):
            warnings.append(f"収集失敗 {entry['councilId']} ({entry['source']}): {entry['error']}")

    if not DATASET_PATH.exists():
        errors.append(f"dataset.json が見つかりません: {DATASET_PATH}")
        finish(errors, warnings, checks, strict, details)
        return

    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    stats = dataset.get("stats", {})
    meetings = dataset.get("meetings", [])

    def add_findings(findings):
        errors.extend(findings[0])
        warnings.extend(findings[1])

    add_findings(check_held(dataset, sample))

    # 0. sources.json ↔ councilGroups ↔ enriched_schema.json 整合チェック
    if not ENRICHED_SCHEMA_PATH.exists():
        errors.append(f"enriched_schema.json が見つかりません: {ENRICHED_SCHEMA_PATH}")
    else:
        schema = json.loads(ENRICHED_SCHEMA_PATH.read_text(encoding="utf-8"))
        schema_errs = check_sources_schema_consistency(sources, schema)
        errors.extend(schema_errs)
        checks["sourcesSchemaConsistencyErrors"] = len(schema_errs)

    # 1. 規模チェック
    m_count = stats.get("meetingCount", 0)
    d_count = stats.get("detailedCount", 0)
    doc_count = stats.get("documentCount", 0)
    checks["stats"] = {
        "meetingCount": m_count,
        "detailedCount": d_count,
        "documentCount": doc_count,
        "councilCount": stats.get("councilCount", 0),
        "collectedAt": dataset.get("collectedAt", ""),
        "maxDate": stats.get("maxDate", ""),
    }

    if m_count != len(meetings):
        errors.append(f"stats.meetingCount ({m_count}) と meetings 配列長 ({len(meetings)}) が不一致です")
    if m_count < MIN_MEETINGS:
        errors.append(f"収録会議数が下限 ({MIN_MEETINGS}) を下回っています: {m_count}")
    if d_count < MIN_DETAILED:
        errors.append(f"詳細整理付き会議数が下限 ({MIN_DETAILED}) を下回っています: {d_count}")
    if doc_count < MIN_DOCUMENTS:
        errors.append(f"公式配付資料数が下限 ({MIN_DOCUMENTS}) を下回っています: {doc_count}")

    # 2. 全会議体カバレッジ
    counts_by_council: dict[str, int] = {c["id"]: 0 for c in sources["councils"]}
    for m in meetings:
        cid = m.get("councilId")
        if cid in counts_by_council:
            counts_by_council[cid] += 1
    zero_councils = [cid for cid, cnt in counts_by_council.items() if cnt == 0]
    if zero_councils:
        errors.append(f"収録件数0件の会議体があります: {', '.join(sorted(zero_councils))}")
    checks["zeroCouncils"] = zero_councils

    # 3. 必須フィールドと公式URL検証
    bad_meetings: list[str] = []
    undated_meetings: list[str] = []
    bad_urls: list[str] = []
    seen_ids: set[str] = set()
    dup_ids: list[str] = []
    for m in meetings:
        mid = m.get("id", "")
        if not mid or not m.get("headline") or not m.get("councilId"):
            bad_meetings.append(mid or "(empty-id)")
        if not m.get("date") and m.get("minutesStatus") != "scheduled":
            undated_meetings.append(mid)
        if mid in seen_ids:
            dup_ids.append(mid)
        seen_ids.add(mid)
        for key in ("materialsUrl", "minutesUrl", "noticeUrl", "sourceIndexUrl"):
            val = m.get(key)
            if val is not None and not is_valid_http_url(val):
                bad_urls.append(f"{mid}.{key}={val}")
        for doc in m.get("documents", []):
            if not is_valid_http_url(doc.get("url")):
                bad_urls.append(f"{mid}.doc={doc.get('url')}")
    if bad_meetings:
        errors.append(f"必須項目欠損の会議があります ({len(bad_meetings)}件): {sample('bad_meetings', bad_meetings)}")
    if undated_meetings:
        errors.append(f"開催日が欠落している会議があります ({len(undated_meetings)}件): {sample('undated_meetings', undated_meetings)}")
    if dup_ids:
        errors.append(f"重複会議IDがあります: {sample('dup_ids', dup_ids)}")
    if bad_urls:
        errors.append(f"不正な公式URLがあります ({len(bad_urls)}件): {sample('bad_urls', bad_urls)}")

    # 4. 収集・要約レポートの異常確認（直近実行がある場合）
    if COLLECT_REPORT_PATH.exists():
        cr = json.loads(COLLECT_REPORT_PATH.read_text(encoding="utf-8"))
        checks["collectReport"] = {
            "collectedAt": cr.get("collectedAt"),
            "failedCouncils": len(cr.get("failedCouncils", [])),
            "emptyCouncils": cr.get("emptyCouncils", []),
            "fallbackPreservedCount": cr.get("fallbackPreservedCount", 0),
        }
        if cr.get("failedCouncils"):
            names = [f"{x.get('councilId')}({x.get('error')})" for x in cr["failedCouncils"]]
            warnings.append(f"collect.py で取得失敗した会議体があります（既存データ保全済）: {', '.join(sorted(names))}")
        if cr.get("emptyCouncils"):
            warnings.append(f"collect.py で0件解析となった会議体があります（HTML構造変化の疑い）: {', '.join(sorted(cr['emptyCouncils']))}")

        warnings.extend(collect_report_warnings(cr, sample))

    if SUMMARIZE_REPORT_PATH.exists():
        sr = json.loads(SUMMARIZE_REPORT_PATH.read_text(encoding="utf-8"))
        checks["summarizeReport"] = {
            "ranAt": sr.get("ranAt"),
            "backend": sr.get("backend"),
            "targeted": sr.get("targetedCount", 0),
            "succeeded": len(sr.get("succeededIds", [])),
            "failed": len(sr.get("failed", [])),
            "deferred": sr.get("deferredCount", 0),
        }
        if sr.get("failed"):
            fids = [f"{x.get('id')}({x.get('reason')})" for x in sr["failed"]]
            warnings.append(f"summarize.py で要約失敗またはスキーマ不正がありました: {sample('fids', fids)}")
        if sr.get("backend") == "none" and (sr.get("targetedCount", 0) > 0 or sr.get("deferredCount", 0) > 0):
            warnings.append(
                f"summarize.py が backend=none（APIキー・CLI未設定）で未実行のままです "
                f"(対象={sr.get('targetedCount', 0)}件, 繰越={sr.get('deferredCount', 0)}件)"
            )
        elif sr.get("deferredCount", 0) > 0:
            warnings.append(f"summarize.py に未処理の繰越会議が {sr.get('deferredCount', 0)} 件残っています")

    regulatory_raw_path = ROOT / "data" / "raw" / "regulatory_raw.json"
    if regulatory_raw_path.exists():
        rr = json.loads(regulatory_raw_path.read_text(encoding="utf-8"))
        cmeta = rr.get("collectMeta") or {}
        pcm_errors = (cmeta.get("publicComments") or {}).get("errors") or []
        law_errors = cmeta.get("lawErrors") or []
        checks["regulatoryReport"] = {
            "collectedAt": rr.get("collectedAt"),
            "publicCommentCount": len(rr.get("publicComments") or []),
            "lawCount": len(rr.get("laws") or []),
            "pcmErrorCount": len(pcm_errors),
            "lawErrorCount": len(law_errors),
        }
        if pcm_errors:
            warnings.append(f"e-Gov パブコメ RSS 収集でエラーがありました: {sample('pcm_errors', pcm_errors, 3)}")
        if law_errors:
            warnings.append(f"e-Gov 法令 API 収集でエラーがありました: {sample('law_errors', law_errors, 3)}")

    if UNIVERSE_REPORT_PATH.exists():
        ur = json.loads(UNIVERSE_REPORT_PATH.read_text(encoding="utf-8"))
        uc = ur.get("counts", {})
        checks["universeReport"] = {
            "checkedAt": ur.get("checkedAt"),
            "parentCount": ur.get("parentCount", 0),
            "totalActiveChildren": uc.get("totalActiveChildren", 0),
            "tracked": uc.get("tracked", 0),
            "pending": uc.get("pending", 0),
            "excluded": uc.get("excluded", 0),
            "unclassified": uc.get("unclassified", 0),
            "launchedPending": uc.get("launchedPending", 0),
            "fetchErrors": len(ur.get("fetchErrors", [])),
        }
        if ur.get("unclassified"):
            names = [f"{x.get('name')} ({x.get('url')})" for x in ur["unclassified"]]
            warnings.append(
                f"文科省の公式親一覧に未分類の新設・未判定会議があります ({len(ur['unclassified'])}件): {sample('unclassified', names)}"
            )
        if ur.get("launchedPending"):
            names = [f"{x.get('name')} ({x.get('path')})" for x in ur["launchedPending"]]
            warnings.append(
                f"開催待ち会議に第1回が公開されました（sources.councils への昇格候補）: {sample('launchedPending', names)}"
            )
        if ur.get("reactivatedExcluded"):
            names = [f"{x.get('name')} ({x.get('path')})" for x in ur["reactivatedExcluded"]]
            warnings.append(
                f"過去期として除外済みの会議に今年の開催実績を検知しました（除外理由の再確認が必要）: {sample('reactivatedExcluded', names)}"
            )
        if ur.get("zeroChildParents"):
            pids = [str(x.get("parentId")) for x in ur["zeroChildParents"]]
            warnings.append(
                f"母集団チェックで子リンク0件となった親一覧があります（HTML構造変更の可能性）: {', '.join(sorted(pids))}"
            )
        if ur.get("fetchErrors"):
            pids = [f"{x.get('parentId')}({x.get('error')})" for x in ur["fetchErrors"]]
            warnings.append(f"母集団チェックで取得失敗した親一覧があります: {', '.join(sorted(pids))}")
        checked_at = ur.get("checkedAt")
        try:
            u_age = report_age_days(checked_at, datetime.now(JST))
        except (ValueError, TypeError):
            warnings.append(f"universe_report.json の checkedAt が未設定または形式不正です: {checked_at}")
        else:
            checks["universeReport"]["ageDays"] = u_age
            if u_age > STALE_UNIVERSE_DAYS:
                warnings.append(f"母集団チェック (universe_report.json) が {u_age} 日間更新されていません（{checked_at}）")

    # 5. 静的AI配信層（ルート4）の整合性確認
    required_exports = [
        PUBLIC_DIR / "llms.txt",
        PUBLIC_DIR / "llms-full.txt",
        PUBLIC_DIR / "api" / "v1" / "index.json",
        PUBLIC_DIR / "api" / "v1" / "themes.json",
        PUBLIC_DIR / "api" / "v1" / "councils.json",
        PUBLIC_DIR / "api" / "v1" / "meetings.json",
        PUBLIC_DIR / "api" / "v1" / "actions.json",
        PUBLIC_DIR / "api" / "v1" / "visuals.json",
    ]
    missing_exports = [str(p.relative_to(ROOT)) for p in required_exports if not p.exists()]
    if missing_exports:
        errors.append(f"AI配信ファイルが欠損しています: {', '.join(missing_exports)}")
    else:
        api_meetings = json.loads((PUBLIC_DIR / "api" / "v1" / "meetings.json").read_text(encoding="utf-8"))
        if api_meetings.get("count") != m_count:
            errors.append(f"api/v1/meetings.json 件数 ({api_meetings.get('count')}) と dataset.json ({m_count}) が不一致です")
        api_visuals = json.loads((PUBLIC_DIR / "api" / "v1" / "visuals.json").read_text(encoding="utf-8"))
        vis_n = api_visuals.get("meta", {}).get("vectorizedMeetings", 0)
        if vis_n < 500:
            errors.append(f"api/v1/visuals.json の解析対象会議数が下限未満です: {vis_n}")
        rn_nodes = ((api_visuals.get("recentNetwork") or {}).get("windows") or {}).get("3m", {}).get("nodes") or []
        if len(rn_nodes) < 10:
            errors.append(f"api/v1/visuals.json の recentNetwork(3m) ノード数が下限未満です: {len(rn_nodes)}")
        detail_files = list((PUBLIC_DIR / "api" / "v1" / "meetings").glob("*.json"))
        md_meeting_files = list((PUBLIC_DIR / "md" / "meetings").glob("*.md"))
        md_theme_files = list((PUBLIC_DIR / "md" / "themes").glob("*.md"))
        checks["aiExports"] = {
            "apiMeetingFiles": len(detail_files),
            "mdMeetingFiles": len(md_meeting_files),
            "mdThemeFiles": len(md_theme_files),
            "llmsTxtBytes": (PUBLIC_DIR / "llms.txt").stat().st_size,
            "llmsFullTxtBytes": (PUBLIC_DIR / "llms-full.txt").stat().st_size,
        }
        if len(detail_files) != m_count:
            errors.append(f"api/v1/meetings/*.json 件数 ({len(detail_files)}) != {m_count}")
        if len(md_meeting_files) != m_count:
            errors.append(f"md/meetings/*.md 件数 ({len(md_meeting_files)}) != {m_count}")
        if len(md_theme_files) != len(dataset.get("themes", [])):
            errors.append(f"md/themes/*.md 件数 ({len(md_theme_files)}) != {len(dataset.get('themes', []))}")

        # sourceArchive 引き継ぎ・llms.txt 絶対URL/グループ数・UTF-8 _headers・sitemap の整合検証
        api_meeting_list = api_meetings.get("meetings", [])
        warp_count = sum(1 for m in api_meeting_list if m.get("sourceArchive") == "ndl-warp")
        kokkai_count = sum(1 for m in api_meeting_list if m.get("sourceArchive") == "ndl-kokkai")
        checks["aiExports"]["warpArchiveCount"] = warp_count
        checks["aiExports"]["kokkaiArchiveCount"] = kokkai_count
        if warp_count == 0 or kokkai_count == 0:
            errors.append(f"api/v1/meetings.json に sourceArchive が引き継がれていません (warp={warp_count}, kokkai={kokkai_count})")

        llms_text = (PUBLIC_DIR / "llms.txt").read_text(encoding="utf-8")
        if "4グループ" in llms_text:
            errors.append("public/llms.txt に旧表記 '4グループ' が残っています")
        if "https://aramashi.app/api/v1/index.json" not in llms_text:
            errors.append("public/llms.txt のエンドポイントが絶対URL (https://aramashi.app/...) になっていません")
        external_gov_domains = (
            "mext.go.jp",
            "cao.go.jp",
            "cas.go.jp",
            "mof.go.jp",
            "kokkai.ndl.go.jp",
            "warp.ndl.go.jp",
            "e-gov.go.jp",
        )
        leaked_domains = [d for d in external_gov_domains if d in llms_text]
        if leaked_domains:
            errors.append(
                f"public/llms.txt に官公庁・国会等の外部URLが含まれています（静的JSONへ誘導してください）: {', '.join(leaked_domains)}"
            )

        headers_path = PUBLIC_DIR / "_headers"
        if not headers_path.exists():
            errors.append("public/_headers が存在しません")
        else:
            headers_text = headers_path.read_text(encoding="utf-8")
            if "text/plain; charset=utf-8" not in headers_text:
                errors.append("public/_headers に 'text/plain; charset=utf-8' の指定がありません")

        sitemap_path = PUBLIC_DIR / "sitemap.xml"
        if sitemap_path.exists():
            sitemap_text = sitemap_path.read_text(encoding="utf-8")
            if "/design-system/" in sitemap_text:
                errors.append("public/sitemap.xml に除外済みの '/design-system/' が含まれています")
            if "/updates/" not in sitemap_text:
                errors.append("public/sitemap.xml に '/updates/' が含まれていません")
            if "/visuals/" not in sitemap_text or "/visuals/recent-network/" not in sitemap_text:
                errors.append("public/sitemap.xml に '/visuals/' または '/visuals/recent-network/' が含まれていません")

        feed_path = PUBLIC_DIR / "feed.xml"
        if not feed_path.exists():
            errors.append("public/feed.xml が生成されていません")
        else:
            import xml.etree.ElementTree as ET
            try:
                feed_root = ET.fromstring(feed_path.read_text(encoding="utf-8"))
                entries = feed_root.findall("{http://www.w3.org/2005/Atom}entry")
                checks["aiExports"]["atomEntryCount"] = len(entries)
                if len(entries) == 0:
                    errors.append("public/feed.xml の entry が 0 件です")
            except ET.ParseError as exc:
                errors.append(f"public/feed.xml の XML 構文エラー: {exc}")

    # 6. 禁止文字列チェック
    export_text_files = [
        PUBLIC_DIR / "llms.txt",
        PUBLIC_DIR / "llms-full.txt",
        PUBLIC_DIR / "feed.xml",
        *(PUBLIC_DIR / "md" / "themes").glob("*.md"),
        *(PUBLIC_DIR / "md" / "meetings").glob("*.md"),
    ]
    arrow_hits = scan_forbidden_text(export_text_files, "↗")
    add_findings(judge_forbidden_text("↗", arrow_hits, dataset, "AI配信テキスト", sample))

    # 5b. ソース CSS のベンダー接頭辞順序チェック（標準プロパティの後置を禁止）
    src_style_files = [
        p for p in SRC_DIR.rglob("*") if p.is_file() and p.suffix in {".css", ".astro"}
    ]
    css_order_violations = scan_css_vendor_prefix_order(src_style_files)
    if css_order_violations:
        errors.append(
            "CSS のベンダー接頭辞が標準プロパティより後に書かれています（ミニファイで標準側が削られる恐れ）: "
            + sample('css_order_violations', css_order_violations)
        )
    checks["cssVendorPrefixOrderViolations"] = len(css_order_violations)

    if check_dist and DIST_DIR.exists():
        dist_files = [p for p in DIST_DIR.rglob("*") if p.is_file() and p.suffix in {".html", ".txt", ".md", ".json", ".js", ".css"}]
        dist_arrows = scan_forbidden_text(dist_files, "↗")
        dist_console = scan_forbidden_text([p for p in dist_files if p.suffix in {".html", ".txt", ".md"}], "コンソール")
        add_findings(judge_forbidden_text("↗", dist_arrows, dataset, "dist/", sample))
        add_findings(judge_forbidden_text("コンソール", dist_console, dataset, "dist/", sample))
        dist_css_stripped = scan_dist_css_stripped_standard_props(DIST_DIR)
        if dist_css_stripped:
            errors.append(
                f"dist/ のビルド済み CSS から標準 backdrop-filter が欠落しています: {sample('dist_css_stripped', dist_css_stripped)}"
            )
        checks["distCssStrippedStandardProps"] = len(dist_css_stripped)
        if (DIST_DIR / "design-system").exists():
            errors.append("dist/design-system/ が生成されています（公開サイトから除外対象）")
        if not (DIST_DIR / "timeline" / "index.html").exists():
            errors.append("dist/timeline/index.html が生成されていません")
        if not (DIST_DIR / "visuals" / "index.html").exists():
            errors.append("dist/visuals/index.html が生成されていません")
        if not (DIST_DIR / "visuals" / "recent-network" / "index.html").exists():
            errors.append("dist/visuals/recent-network/index.html が生成されていません")
        if not (DIST_DIR / "api" / "v1" / "archive-map.json").exists():
            errors.append("dist/api/v1/archive-map.json が生成されていません")

        # 主要ページの内部リンク切れ検査
        import re
        href_re = re.compile(r'href="(/[^"#?]*)"')
        sample_htmls = [
            DIST_DIR / "index.html",
            DIST_DIR / "timeline" / "index.html",
            DIST_DIR / "visuals" / "index.html",
            DIST_DIR / "updates" / "index.html",
            DIST_DIR / "about" / "index.html",
            DIST_DIR / "themes" / "index.html",
            DIST_DIR / "terms" / "index.html",
            DIST_DIR / "404.html",
        ]
        sample_htmls.extend(sorted((DIST_DIR / "visuals").glob("*/index.html")))
        sample_htmls.extend(sorted((DIST_DIR / "themes").glob("*/index.html"))[:6])
        sample_htmls.extend(sorted((DIST_DIR / "meetings").glob("*/index.html"))[:5])
        broken_links: list[str] = []
        for hp in sample_htmls:
            if not hp.exists():
                continue
            for m_href in href_re.finditer(hp.read_text(encoding="utf-8", errors="ignore")):
                rel = m_href.group(1)
                if rel.startswith("//") or rel.startswith("/__auth/"):
                    continue
                clean = rel.lstrip("/")
                target_a = DIST_DIR / clean
                target_b = (DIST_DIR / clean / "index.html") if not clean or rel.endswith("/") else (DIST_DIR / f"{clean}.html")
                if not (target_a.is_file() or target_b.is_file() or (target_a.is_dir() and (target_a / "index.html").is_file())):
                    broken_links.append(f"{hp.relative_to(DIST_DIR)} -> {rel}")
        if broken_links:
            errors.append(f"dist/ 内にリンク切れがあります: {sample('broken_links', broken_links)}")

        # /updates/ ビルド済み HTML に直近120日以内の法令イベントが反映されているか検証
        updates_html_path = DIST_DIR / "updates" / "index.html"
        reg_json_path = PUBLIC_DIR / "api" / "v1" / "regulatory.json"
        if updates_html_path.exists() and reg_json_path.exists():
            try:
                reg_data = json.loads(reg_json_path.read_text(encoding="utf-8"))
                ref_date_str = (
                    (dataset.get("recentUpdates") or {}).get("collectedAt")
                    or dataset.get("collectedAt")
                    or dataset.get("generatedAt")
                    or ""
                )[:10]
                if len(ref_date_str) == 10:
                    ref_dt = datetime.strptime(ref_date_str, "%Y-%m-%d")
                    win_start = (ref_dt - timedelta(days=120)).strftime("%Y-%m-%d")
                    expected_laws = [
                        law for law in reg_data.get("laws", [])
                        if (law.get("latestEnforcementDate") or "") >= win_start
                    ]
                    if expected_laws:
                        updates_html = updates_html_path.read_text(encoding="utf-8", errors="ignore")
                        missing_laws = [
                            law.get("title", law.get("lawId", ""))
                            for law in expected_laws
                            if law.get("title") and law["title"] not in updates_html
                        ]
                        if missing_laws:
                            errors.append(
                                f"dist/updates/index.html に直近120日以内の法令イベントが含まれていません: {', '.join(missing_laws)}"
                            )
            except Exception as exc:
                warnings.append(f"dist/updates/index.html の法令イベント検証でエラー: {exc}")

        checks["distVerified"] = True

    # 7. 鮮度チェック・要再確認要約（summaryStale）の記録
    stale_ids = [m["id"] for m in dataset.get("meetings", []) if m.get("summaryStale")]
    curated_stale_ids: list[str] = []
    enriched_dir = ROOT / "data" / "enriched"
    if enriched_dir.exists():
        for mid in stale_ids:
            ep = enriched_dir / f"{mid}.json"
            if ep.exists():
                try:
                    ed = json.loads(ep.read_text(encoding="utf-8"))
                    if ed.get("curated"):
                        curated_stale_ids.append(mid)
                except Exception:
                    pass
    checks["staleSummaries"] = {
        "total": len(stale_ids),
        "curatedCount": len(curated_stale_ids),
        "curatedIds": curated_stale_ids,
    }
    if curated_stale_ids:
        warnings.append(
            f"編集済み(curated)要約のうち {len(curated_stale_ids)} 件で原資料が更新され要再確認(summaryStale)になっています: {sample('curated_stale_ids', curated_stale_ids)}"
        )

    now = datetime.now(JST)
    collected_at = dataset.get("collectedAt", "")
    if collected_at:
        try:
            age_days = report_age_days(collected_at, now)
            checks["collectAgeDays"] = age_days
            if age_days > STALE_COLLECT_DAYS:
                warnings.append(f"最終収集日時から {age_days} 日経過しています（{collected_at}）")
        except (ValueError, TypeError):
            warnings.append(f"collectedAt の形式が不正です: {collected_at}")
    max_date = stats.get("maxDate", "")
    if max_date:
        try:
            mdt = datetime.strptime(max_date, "%Y-%m-%d").replace(tzinfo=JST)
            gap_days = (now - mdt).days
            checks["latestMeetingAgeDays"] = gap_days
            if gap_days > STALE_LATEST_MEETING_DAYS:
                warnings.append(f"最新収録会議日 ({max_date}) から {gap_days} 日更新がありません")
        except ValueError:
            pass

    finish(errors, warnings, checks, strict, details)


def finish(errors: list[str], warnings: list[str], checks: dict, strict: bool, details: dict) -> None:
    status = "error" if errors else ("warning" if warnings else "ok")
    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    report = {
        "checkedAt": now_iso,
        "status": status,
        "fingerprint": report_fingerprint(errors, warnings, details),
        "errors": errors,
        "warnings": warnings,
        "checks": checks,
    }
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    md_lines = [
        f"# あらまし 健全性チェック結果（`{status.upper()}`）",
        "",
        f"- 点検日時: `{now_iso}`",
    ]
    st = checks.get("stats") or {}
    if st:
        md_lines.append(
            f"- 収録規模: {st.get('councilCount')}会議体 / {st.get('meetingCount')}会議（詳細整理 {st.get('detailedCount')}回）/ 資料 {st.get('documentCount')}件（最新 {st.get('maxDate')}）"
        )
    if errors:
        md_lines.extend(["", "## エラー（要対応）"])
        for e in errors:
            md_lines.append(f"- {e}")
    if warnings:
        md_lines.extend(["", "## 警告（確認推奨）"])
        for w in warnings:
            md_lines.append(f"- {w}")
    if not errors and not warnings:
        md_lines.extend(["", "すべての整合性・規約・鮮度チェックを通過しました。"])
    OUT_MD.write_text("\n".join(md_lines) + "\n", encoding="utf-8")

    print(f"[health] status={status} errors={len(errors)} warnings={len(warnings)} -> {OUT_JSON}")
    for e in errors:
        print(f"  [ERROR] {e}", file=sys.stderr)
    for w in warnings:
        print(f"  [WARN]  {w}", file=sys.stderr)

    if errors or (strict and warnings):
        sys.exit(1)


if __name__ == "__main__":
    main()
