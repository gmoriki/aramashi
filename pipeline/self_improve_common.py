#!/usr/bin/env python3
"""
あらまし（daigaku-watch）自己改善サイクルの共通コア。

他者からのリクエスト・人間起票 Issue と、AI 起票 Issue（レーンA: 週次品質監査 /
レーンB: 月次展望リサーチ）を「実態（ラベル・権限・重複検知・着手ゲート）」と
「見た目（タイトル接頭辞・ラベル色・識別バナー）」の両面で厳格に分離する。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
LABELS_SPEC_PATH = ROOT / ".github" / "labels.json"
PRINCIPLES_PATH = ROOT / "QUALITY_PRINCIPLES.md"
JST = timezone(timedelta(hours=9))

MANIFEST_VERSION = 1
MARKER_PREFIX = "<!-- aramashi-self-improve:"
MARKER_SUFFIX = "-->"
MARKER_RE = re.compile(r"<!--\s*aramashi-self-improve:\s*(\{.*?\})\s*-->", re.DOTALL)
FINGERPRINT_RE = re.compile(r"^[a-z0-9][a-z0-9:_-]{2,95}$")
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
MENTION_RE = re.compile(r"(?<![A-Za-z0-9_])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))")

ORIGIN_LABELS = (
    "origin:human",
    "origin:user-form",
    "origin:ai-audit",
    "origin:ai-strategy",
)
AI_ORIGIN_LABELS = ("origin:ai-audit", "origin:ai-strategy")
HUMAN_ORIGIN_LABELS = ("origin:human", "origin:user-form")
IMPLEMENTABLE_ORIGIN_LABELS = ("origin:ai-audit", "origin:human", "origin:user-form")

STATUS_LABELS = (
    "status:needs-triage",
    "status:ai-ready",
    "status:ai-in-progress",
    "status:needs-human",
    "status:no-auto-ai",
)
AREA_LABELS = (
    "area:data-quality",
    "area:pipeline",
    "area:ui",
    "area:strategy",
)

AUDIT_AREA_PREFIXES: dict[str, str] = {
    "area:data-quality": "[AI監査/品質]",
    "area:pipeline": "[AI監査/保守]",
    "area:ui": "[AI監査/UI]",
}

LANE_RULES: dict[str, dict[str, Any]] = {
    "audit": {
        "origin": "origin:ai-audit",
        "max_issues": 3,
        "allowed_areas": ("area:data-quality", "area:pipeline", "area:ui"),
        "required_statuses": ("status:needs-triage",),
        "forbidden_labels": (
            "origin:human",
            "origin:user-form",
            "origin:ai-strategy",
            "area:strategy",
            "status:ai-ready",
            "status:ai-in-progress",
        ),
    },
    "strategy": {
        "origin": "origin:ai-strategy",
        "max_issues": 1,
        "allowed_areas": ("area:strategy",),
        "required_statuses": ("status:needs-triage", "status:no-auto-ai"),
        "forbidden_labels": (
            "origin:human",
            "origin:user-form",
            "origin:ai-audit",
            "area:data-quality",
            "area:pipeline",
            "area:ui",
            "status:ai-ready",
            "status:ai-in-progress",
        ),
    },
}

DEFAULT_GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-4-neon")
DEFAULT_AGY_MODEL = os.environ.get("AGY_MODEL", "gemini-4-carbon-medium")
AGY_TIMEOUT_SEC = int(os.environ.get("AGY_TIMEOUT_SEC", "120"))


def now_jst() -> datetime:
    return datetime.now(JST)


def load_known_labels(path: Path = LABELS_SPEC_PATH) -> dict[str, dict[str, str]]:
    if not path.is_file():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, list):
        raise ValueError(f"labels spec must be a JSON list: {path}")
    out: dict[str, dict[str, str]] = {}
    for item in raw:
        name = item.get("name")
        if isinstance(name, str) and name.strip():
            out[name] = {
                "name": name,
                "color": str(item.get("color", "")).lstrip("#"),
                "description": str(item.get("description", "")),
            }
    return out


def has_unneutralized_mention(text: str) -> bool:
    """
    Markdown のコード領域解釈に依存せず（fail-closed）、テキスト全域で
    未無害化の GitHub @mention パターンが存在するか判定する。
    """
    return bool(MENTION_RE.search(text or ""))


def sanitize_text_for_issue(text: str) -> str:
    """
    他者への無断メンションや埋め込みマーカー偽装を全域で無害化する。
    コード領域か否かの曖昧な判定を避け、@username を全角 ＠username へ一律置換する。
    """
    cleaned = MARKER_RE.sub("", text or "")
    cleaned = MENTION_RE.sub(r"＠\1", cleaned)
    cleaned = re.sub(r"&(?=#|commat;|num;)", "&amp;", cleaned, flags=re.I)
    cleaned = re.sub(r"(?<!\\)((?:\\\\)*)!\[", r"\1\\![", cleaned)
    cleaned = re.sub(r"<(?=[A-Za-z/!])", "&lt;", cleaned)
    return cleaned.strip()


def normalize_fingerprint(value: str) -> str:
    slug = re.sub(r"[^a-z0-9:_-]+", "-", (value or "").lower()).strip("-_:")
    if len(slug) > 95:
        slug = slug[:95].rstrip("-_:")
    return slug


def build_marker(lane: str, origin: str, fingerprint: str) -> str:
    payload = {
        "version": MANIFEST_VERSION,
        "lane": lane,
        "origin": origin,
        "fingerprint": fingerprint,
    }
    return f"{MARKER_PREFIX} {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))} {MARKER_SUFFIX}"


def parse_marker(body: str | None) -> dict[str, Any] | None:
    if not isinstance(body, str) or not body:
        return None
    matches = MARKER_RE.findall(body)
    if len(matches) != 1:
        return None
    try:
        data = json.loads(matches[0])
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) else None


def expected_title_prefix(lane: str, area: str, run_month: str | None = None) -> str:
    if lane == "audit":
        if area not in AUDIT_AREA_PREFIXES:
            raise ValueError(f"Unsupported audit area: {area}")
        return AUDIT_AREA_PREFIXES[area]
    if lane == "strategy":
        month = run_month or now_jst().strftime("%Y-%m")
        if not MONTH_RE.match(month):
            raise ValueError(f"Invalid strategy month (YYYY-MM): {month}")
        return f"[AI展望/{month}]"
    raise ValueError(f"Unsupported lane: {lane}")


def strip_known_ai_prefixes(title: str) -> str:
    t = (title or "").strip()
    t = re.sub(r"^\[AI監査/(?:品質|保守|UI)\]\s*", "", t)
    t = re.sub(r"^\[AI展望/\d{4}-\d{2}\]\s*", "", t)
    return t.strip()


def build_banner(lane: str, area: str) -> str:
    if lane == "audit":
        area_label = {
            "area:data-quality": "データ品質（最優先）",
            "area:pipeline": "パイプライン・保守性",
            "area:ui": "UI・導線",
        }.get(area, area)
        return (
            "> [!NOTE]\n"
            f"> **AI週次品質監査（レーンA / {area_label}）による自動起票です。**\n"
            "> 利用者・メンテナー起票（`origin:human`）とは分離されています。"
            "メンテナーが `status:ai-ready` を明示付与するまで実装AIは自動着手しません。"
        )
    if lane == "strategy":
        return (
            "> [!IMPORTANT]\n"
            "> **AI月次展望リサーチ（レーンB / `area:strategy`）による企画提案です。**\n"
            "> 日常の品質修正・他者リクエストとは分離されており、`status:no-auto-ai` により実装AIの自動着手は禁止されています。"
        )
    raise ValueError(f"Unsupported lane: {lane}")


def format_issue_payload(
    *,
    lane: str,
    area: str,
    fingerprint: str,
    title: str,
    body: str,
    run_month: str | None = None,
    extra_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """レーン規約に沿った見た目・実態分離済みの Issue ペイロードを組み立てる。"""
    if lane not in LANE_RULES:
        raise ValueError(f"Unsupported lane: {lane}")
    rule = LANE_RULES[lane]
    if area not in rule["allowed_areas"]:
        raise ValueError(f"Area {area!r} is not allowed for lane {lane!r}")

    fp = normalize_fingerprint(fingerprint)
    if not FINGERPRINT_RE.match(fp):
        raise ValueError(f"Invalid fingerprint: {fingerprint!r} -> {fp!r}")

    prefix = expected_title_prefix(lane, area, run_month=run_month)
    core_title = sanitize_text_for_issue(strip_known_ai_prefixes(title))
    core_title = re.sub(r"\s+", " ", core_title)
    max_core_len = 118 - len(prefix)
    if len(core_title) > max_core_len:
        core_title = core_title[: max_core_len - 1].rstrip() + "…"
    full_title = f"{prefix} {core_title}"

    banner = build_banner(lane, area)
    clean_body = sanitize_text_for_issue(body)
    marker = build_marker(lane, rule["origin"], fp)
    full_body = f"{banner}\n\n{clean_body}\n\n---\n{marker}\n"

    labels = [rule["origin"], area, *rule["required_statuses"]]
    payload: dict[str, Any] = {
        "fingerprint": fp,
        "lane": lane,
        "area": area,
        "title": full_title,
        "body": full_body,
        "labels": labels,
    }
    if extra_meta:
        payload["meta"] = extra_meta
    return payload


def validate_manifest(
    manifest: object,
    *,
    labels_spec_path: Path = LABELS_SPEC_PATH,
) -> list[str]:
    """Safe Outputs マニフェストの厳格検証。問題があればエラー一覧を返す。"""
    errors: list[str] = []
    if not isinstance(manifest, dict):
        return ["manifest must be a JSON object"]

    if manifest.get("version") != MANIFEST_VERSION:
        errors.append(f"manifest version must be {MANIFEST_VERSION}")

    lane = manifest.get("lane")
    if lane not in LANE_RULES:
        errors.append(f"invalid lane: {lane!r}")
        return errors

    rule = LANE_RULES[lane]
    issues = manifest.get("issues")
    if not isinstance(issues, list):
        errors.append("manifest.issues must be a list")
        return errors

    if len(issues) > rule["max_issues"]:
        errors.append(
            f"too many issues for lane={lane}: {len(issues)} > max {rule['max_issues']}"
        )

    known_labels = set(load_known_labels(labels_spec_path).keys())
    seen_fps: set[str] = set()

    for idx, item in enumerate(issues):
        ctx = f"issues[{idx}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}: must be an object")
            continue

        fp = item.get("fingerprint")
        if not isinstance(fp, str) or not FINGERPRINT_RE.match(fp):
            errors.append(f"{ctx}: invalid fingerprint {fp!r}")
        elif fp in seen_fps:
            errors.append(f"{ctx}: duplicate fingerprint in manifest: {fp}")
        else:
            seen_fps.add(fp)

        if item.get("lane") != lane:
            errors.append(f"{ctx}: item.lane ({item.get('lane')!r}) != manifest.lane ({lane!r})")

        labels = item.get("labels")
        if not isinstance(labels, list) or not all(isinstance(lb, str) for lb in labels):
            errors.append(f"{ctx}: labels must be a list of strings")
            continue

        label_set = set(labels)
        if len(label_set) != len(labels):
            errors.append(f"{ctx}: duplicate labels found")

        if known_labels:
            unknown = sorted(lb for lb in label_set if lb not in known_labels)
            if unknown:
                errors.append(f"{ctx}: unknown labels not in .github/labels.json: {unknown}")

        origins = [lb for lb in labels if lb.startswith("origin:")]
        if origins != [rule["origin"]]:
            errors.append(
                f"{ctx}: origin labels must be strictly [{rule['origin']}], got {origins}"
            )

        areas = [lb for lb in labels if lb.startswith("area:")]
        if len(areas) != 1 or areas[0] not in rule["allowed_areas"]:
            errors.append(
                f"{ctx}: area label must be exactly one of {rule['allowed_areas']}, got {areas}"
            )
            area = ""
        else:
            area = areas[0]

        for req in rule["required_statuses"]:
            if req not in label_set:
                errors.append(f"{ctx}: missing required status label {req!r}")

        forbidden_hits = sorted(lb for lb in rule["forbidden_labels"] if lb in label_set)
        if forbidden_hits:
            errors.append(f"{ctx}: forbidden labels present: {forbidden_hits}")

        title = item.get("title")
        if not isinstance(title, str) or not title.strip():
            errors.append(f"{ctx}: empty title")
        else:
            if len(title) > 120:
                errors.append(f"{ctx}: title exceeds 120 chars ({len(title)})")
            if has_unneutralized_mention(title):
                errors.append(f"{ctx}: unneutralized @mention found in title")
            if MARKER_RE.search(title):
                errors.append(f"{ctx}: machine marker found in title")
            if lane == "audit" and area:
                pref = AUDIT_AREA_PREFIXES[area]
                if not title.startswith(f"{pref} "):
                    errors.append(f"{ctx}: title must start with '{pref} '")
            elif lane == "strategy":
                if not re.match(r"^\[AI展望/\d{4}-(0[1-9]|1[0-2])\] .+", title):
                    errors.append(f"{ctx}: strategy title must start with '[AI展望/YYYY-MM] '")

        body = item.get("body")
        if not isinstance(body, str) or not body.strip():
            errors.append(f"{ctx}: empty body")
        else:
            if len(body) > 16000:
                errors.append(f"{ctx}: body exceeds 16000 chars ({len(body)})")
            if has_unneutralized_mention(body):
                errors.append(f"{ctx}: unneutralized @mention found in body")

            # 正規バナー全文一致を強制（偽バナー混入を拒否）
            if area:
                expected_banner = build_banner(lane, area)
                if not body.startswith(f"{expected_banner}\n\n"):
                    errors.append(f"{ctx}: body must begin with exact canonical lane banner")

            # マーカーは厳密に1個のみかつ末尾配置を強制
            marker_matches = MARKER_RE.findall(body)
            if len(marker_matches) != 1:
                errors.append(
                    f"{ctx}: body must contain exactly one machine marker, found {len(marker_matches)}"
                )
            else:
                marker = parse_marker(body)
                if not marker:
                    errors.append(f"{ctx}: invalid machine marker JSON")
                else:
                    if marker.get("lane") != lane:
                        errors.append(f"{ctx}: marker.lane mismatch")
                    if marker.get("origin") != rule["origin"]:
                        errors.append(f"{ctx}: marker.origin mismatch")
                    if marker.get("fingerprint") != fp:
                        errors.append(f"{ctx}: marker.fingerprint mismatch")
                    if isinstance(fp, str) and FINGERPRINT_RE.match(fp):
                        expected_tail = f"\n---\n{build_marker(lane, rule['origin'], fp)}"
                        if not body.rstrip().endswith(expected_tail):
                            errors.append(f"{ctx}: body must end with canonical separator and marker")

    return errors


def _issue_label_names(issue: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for lb in issue.get("labels", []) or []:
        if isinstance(lb, str):
            out.add(lb)
        elif isinstance(lb, dict) and isinstance(lb.get("name"), str):
            out.add(lb["name"])
    return out


def classify_issue_origin(issue: dict[str, Any]) -> str:
    """
    Issue の出処を分類する。
    - 複数の origin:* ラベル（未知のものを含む）が混在すれば 'conflict'
    - 未知の origin:* ラベル単体は 'unknown-origin'
    - 既知の origin:* が1つだけならそのラベル名
    """
    labels = _issue_label_names(issue)
    all_origins = sorted(lb for lb in labels if lb.startswith("origin:"))
    if len(all_origins) > 1:
        return "conflict"
    if len(all_origins) == 1:
        only = all_origins[0]
        return only if only in ORIGIN_LABELS else "unknown-origin"
    title = str(issue.get("title", ""))
    if title.startswith("[あらまし自動保守]"):
        return "legacy-auto-maintenance"
    return "unknown"


def extract_open_ai_fingerprints(open_issues: list[dict[str, Any]], lane: str) -> set[str]:
    """
    指定レーンのオープン中 AI Issue のみから fingerprint を抽出する。
    origin:human / origin:user-form / 混在 / 未分類 Issue は完全に無視し干渉しない。
    """
    if lane not in LANE_RULES:
        raise ValueError(f"Unsupported lane: {lane}")
    expected_origin = LANE_RULES[lane]["origin"]
    fingerprints: set[str] = set()
    for issue in open_issues:
        if not isinstance(issue, dict):
            continue
        if issue.get("pull_request"):
            continue
        if issue.get("state", "open") != "open":
            continue
        if classify_issue_origin(issue) != expected_origin:
            continue
        marker = parse_marker(issue.get("body"))
        if not marker:
            continue
        if marker.get("lane") == lane and marker.get("origin") == expected_origin:
            fp = marker.get("fingerprint")
            if isinstance(fp, str) and FINGERPRINT_RE.match(fp):
                fingerprints.add(fp)
    return fingerprints


def can_ai_implement_issue(
    issue: dict[str, Any],
    *,
    label_actor: str | None,
    trusted_maintainers: set[str] | frozenset[str] | None,
) -> tuple[bool, str]:
    """
    将来の実装AIが Draft PR に着手してよい Issue かを fail-closed で厳格判定するゲート。
    - 既知の許可出処（origin:ai-audit / origin:human / origin:user-form）が厳密に1つ必須
    - レーンB（origin:ai-strategy / area:strategy）は常時拒否
    - status:no-auto-ai は常時拒否
    - origin:* の欠落・未知・混在は常時拒否
    - status:ai-ready 必須
    - origin:user-form で status:needs-triage が残っている未確認外部入力は拒否
    - 信頼メンテナー集合（非空）と status:ai-ready 付与者（label_actor）の一致を常時必須
    """
    if not isinstance(issue, dict):
        return False, "invalid issue object"
    if issue.get("pull_request"):
        return False, "target is a pull request, not an issue"
    if issue.get("state", "open") != "open":
        return False, "issue is not open"

    labels = _issue_label_names(issue)
    origin = classify_issue_origin(issue)

    if origin == "conflict":
        return False, "conflicting origin:* labels detected"
    if origin == "origin:ai-strategy" or "area:strategy" in labels:
        return False, "strategy lane issues are strictly human-decision only"
    if origin not in IMPLEMENTABLE_ORIGIN_LABELS:
        return False, f"issue origin {origin!r} is missing or not eligible for AI implementation"
    if "status:no-auto-ai" in labels:
        return False, "status:no-auto-ai explicitly blocks automated implementation"
    if "status:ai-ready" not in labels:
        return False, "missing explicit status:ai-ready approval label"
    if origin == "origin:user-form" and "status:needs-triage" in labels:
        return False, "un-triaged external user-form submission cannot trigger AI implementation"
    if not trusted_maintainers:
        return False, "trusted_maintainers must be a non-empty allowlist"
    if not label_actor or label_actor not in trusted_maintainers:
        return False, f"label actor {label_actor!r} is not in trusted maintainers"

    return True, "ok"


# --- LLM 呼び出し共通ヘルパー（外部依存ゼロ） ---

def find_agy_bin() -> str | None:
    env_bin = os.environ.get("AGY_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    found = shutil.which("agy")
    if found:
        return found
    candidate = Path.home() / ".local" / "bin" / "agy"
    if candidate.is_file():
        return str(candidate)
    return None


def extract_json_object(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\n?", "", text)
        text = re.sub(r"\n?```$", "", text).strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", text):
        try:
            obj, _ = decoder.raw_decode(text, match.start())
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            continue
    raise ValueError(f"JSON object not found in LLM response: {text[:240]}")


def call_gemini_api(
    prompt: str,
    api_key: str,
    *,
    model: str = DEFAULT_GEMINI_MODEL,
    enable_search: bool = False,
    temperature: float = 0.2,
) -> tuple[dict[str, Any], dict[str, Any]]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    gen_cfg: dict[str, Any] = {"temperature": temperature}
    payload: dict[str, Any] = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": gen_cfg,
    }
    if enable_search:
        payload["tools"] = [{"google_search": {}}]
    else:
        gen_cfg["responseMimeType"] = "application/json"

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        res = json.loads(resp.read().decode("utf-8"))

    parts = res["candidates"][0]["content"].get("parts", [])
    non_thought = [
        p.get("text", "")
        for p in parts
        if not p.get("thought") and isinstance(p.get("text"), str)
    ]
    text = "\n".join(non_thought).strip()
    if not text:
        text = "\n".join(p.get("text", "") for p in parts if isinstance(p.get("text"), str)).strip()
    return extract_json_object(text), {
        "backend": "gemini-api",
        "model": model,
        "searchGrounding": enable_search,
    }


def call_agy_cli(
    prompt: str,
    agy_bin: str,
    *,
    model: str = DEFAULT_AGY_MODEL,
) -> tuple[dict[str, Any], dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="aramashi-self-improve-agy-") as tmpdir:
        cmd = [
            agy_bin,
            "--print",
            prompt,
            "--model",
            model,
            "--output-format",
            "json",
            "--disable-slash-commands",
            "--sandbox",
            "--print-timeout",
            f"{AGY_TIMEOUT_SEC}s",
        ]
        res = subprocess.run(
            cmd,
            cwd=tmpdir,
            capture_output=True,
            text=True,
            timeout=AGY_TIMEOUT_SEC + 30,
        )
    if res.returncode != 0:
        err_tail = (res.stderr or res.stdout or "").strip()[-400:]
        raise RuntimeError(f"agy exit={res.returncode}: {err_tail}")
    envelope = extract_json_object(res.stdout)
    if envelope.get("status") != "SUCCESS":
        raise RuntimeError(f"agy status={envelope.get('status')}")
    parsed = extract_json_object(str(envelope.get("response", "")))
    return parsed, {"backend": "agy", "model": model}


def resolve_llm_backend(requested: str = "auto") -> tuple[str, str | None]:
    """利用可能なバックエンドと認証情報（APIキーまたはバイナリパス）を解決する。"""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    agy_bin = find_agy_bin()
    if requested == "none":
        return "none", None
    if requested == "gemini-api":
        return ("gemini-api", api_key) if api_key else ("none", None)
    if requested == "agy":
        return ("agy", agy_bin) if agy_bin else ("none", None)
    if api_key:
        return "gemini-api", api_key
    if agy_bin:
        return "agy", agy_bin
    return "none", None


# --- GitHub REST API クライアント（標準ライブラリのみ） ---

def github_api_request(
    method: str,
    path: str,
    token: str,
    *,
    payload: dict[str, Any] | None = None,
    api_base: str = "https://api.github.com",
) -> Any:
    url = f"{api_base.rstrip('/')}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "aramashi-self-improve",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if data is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else {}


def fetch_open_issues(
    repo: str,
    token: str,
    *,
    labels: str | None = None,
    max_pages: int = 20,
    api_base: str = "https://api.github.com",
) -> list[dict[str, Any]]:
    """
    オープン中 Issue を取得する。
    labels を指定すると対象レーンのみに絞り込み、他者 Issue や PR によるページ消費を防ぐ。
    max_pages に到達してもなお 100 件満杯で次ページがあり得る場合は fail-closed で例外を送出する。
    """
    collected: list[dict[str, Any]] = []
    label_q = f"&labels={urllib.parse.quote(labels, safe=',')}" if labels else ""
    for page in range(1, max_pages + 1):
        path = f"/repos/{repo}/issues?state=open&per_page=100&page={page}{label_q}"
        batch = github_api_request("GET", path, token, api_base=api_base)
        if not isinstance(batch, list) or not batch:
            return collected
        for item in batch:
            if isinstance(item, dict) and not item.get("pull_request"):
                collected.append(item)
        if len(batch) < 100:
            return collected
    # 最終ページが100件満杯＝次ページが残っている可能性が高いため、重複見逃しを防ぐため安全停止
    probe_path = f"/repos/{repo}/issues?state=open&per_page=100&page={max_pages + 1}{label_q}"
    probe = github_api_request("GET", probe_path, token, api_base=api_base)
    if isinstance(probe, list) and probe:
        raise RuntimeError(
            f"Open issues pagination exceeded max_pages={max_pages} (labels={labels!r}); "
            "aborting to prevent duplicate issue creation"
        )
    return collected


def create_github_issue(
    repo: str,
    token: str,
    *,
    title: str,
    body: str,
    labels: list[str],
    api_base: str = "https://api.github.com",
) -> dict[str, Any]:
    return github_api_request(
        "POST",
        f"/repos/{repo}/issues",
        token,
        payload={"title": title, "body": body, "labels": labels},
        api_base=api_base,
    )


def sync_github_labels(
    repo: str,
    token: str,
    *,
    labels_spec_path: Path = LABELS_SPEC_PATH,
    apply: bool = False,
    api_base: str = "https://api.github.com",
) -> dict[str, Any]:
    desired = load_known_labels(labels_spec_path)
    existing_map: dict[str, dict[str, Any]] = {}
    if token:
        for page in range(1, 10):
            batch = github_api_request(
                "GET",
                f"/repos/{repo}/labels?per_page=100&page={page}",
                token,
                api_base=api_base,
            )
            if not isinstance(batch, list) or not batch:
                break
            for item in batch:
                if isinstance(item, dict) and isinstance(item.get("name"), str):
                    existing_map[item["name"]] = item
            if len(batch) < 100:
                break

    actions: list[dict[str, str]] = []
    for name, spec in desired.items():
        current = existing_map.get(name)
        if current is None:
            actions.append({"action": "create", "name": name, "color": spec["color"]})
            if apply:
                github_api_request(
                    "POST",
                    f"/repos/{repo}/labels",
                    token,
                    payload=spec,
                    api_base=api_base,
                )
        else:
            cur_color = str(current.get("color", "")).lstrip("#").lower()
            cur_desc = str(current.get("description") or "")
            if cur_color != spec["color"].lower() or cur_desc != spec["description"]:
                actions.append({"action": "update", "name": name, "color": spec["color"]})
                if apply:
                    encoded = urllib.parse.quote(name, safe="")
                    github_api_request(
                        "PATCH",
                        f"/repos/{repo}/labels/{encoded}",
                        token,
                        payload={
                            "new_name": name,
                            "color": spec["color"],
                            "description": spec["description"],
                        },
                        api_base=api_base,
                    )
            else:
                actions.append({"action": "unchanged", "name": name, "color": spec["color"]})

    return {"repo": repo, "apply": apply, "count": len(desired), "actions": actions}
