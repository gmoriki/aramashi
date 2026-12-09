#!/usr/bin/env python3
"""
レーンB：月次展望・メタ機能拡充リサーチ（Read-Only）。

「あらましは政策ログだけでよいか？」「アカウント制や通知・外部意見フォームは必要か？」など、
日常の品質保守とは独立したプロダクト展望を月に1件だけ構造化して Safe Outputs マニフェストへ出力する。

重要:
  - このスクリプトは Read-Only であり、GitHub Issues への書き込みは一切行わない。
  - 出力する Issue には必ず origin:ai-strategy / area:strategy / status:no-auto-ai を付与し、
    実装AIの自動着手ルートからは完全に隔離する。
  - LLM バックエンドが利用できない場合は、空疎なスパム起票を避けるため既定では issues: [] で無音終了する
    （検証用途でのみ --allow-template-fallback を明示指定できる）。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import self_improve_common as sic  # noqa: E402

DATASET_PATH = ROOT / "src" / "data" / "dataset.json"
README_PATH = ROOT / "README.md"

MONTHLY_STRATEGY_TOPICS: tuple[dict[str, str], ...] = (
    {
        "slug": "non-engineer-feedback-bridge",
        "title": "非エンジニア向け意見・誤り報告フォームと GitHub Issue 連携の最適設計",
        "question": (
            "GitHub アカウントを持たない大学職員・教員から「情報の誤り」「追加してほしい会議体」「使い勝手の要望」を受け取るには、"
            "Google フォーム＋GAS 連携と aramashi.app サイト内フォーム＋Cloudflare Worker（Turnstile付き）のどちらが、"
            "運用負荷・スパム耐性・プロンプトインジェクション隔離の観点で最適か。"
        ),
    },
    {
        "slug": "beyond-policy-log-and-accounts",
        "title": "あらましは政策ログ単体で留まるべきか：アカウント・通知・ブックマーク同期の是非",
        "question": (
            "現在あらましは認証不要・静的配信の政策ログとして軽快さとプライバシー安全性を保っている。"
            "大学職員の継続利用を高めるうえで、アカウント制やメール/RSS/Webhook通知、端末間ブックマーク同期を導入すべきか、"
            "それともアカウントレス（RSS・ローカル保存・MCP連携）を維持する方が本質的価値を守れるか。"
        ),
    },
    {
        "slug": "university-workflow-and-mcp-evolution",
        "title": "大学職員の実務ワークフロー統合と MCP / Agent Skill の次の一手",
        "question": (
            "学内会議ブリーフ作成・規程ギャップ照合・IR/教務の年度計画策定において、"
            "現在の7つの MCP ツールと静的 Markdown/JSON エンドポイントで不足している実務導線は何か。"
            "引き算の設計を崩さずに効く最小のメタ機能拡充案はどれか。"
        ),
    },
    {
        "slug": "source-coverage-and-institutional-tracker",
        "title": "収録ソース拡張の優先順位：他府省新設会議・審議会・一次情報の抜け漏れ点検",
        "question": (
            "現行の収録会議体・国会会議録・e-Gov パブコメ／法令改正履歴に対して、"
            "内閣府・内閣官房・経産省・厚労省・デジタル庁等で新設された大学関連会議・WGや、"
            "大学現場の意思決定で見落とされがちな一次情報（文科省通知・補助金公募・大学団体提言など）に抜け漏れはないか。"
            "追加するなら保守コストと見合う最小単位はどれか。"
        ),
    },
)


def pick_topic(month: str, topic_override: str | None = None) -> dict[str, str]:
    if topic_override and topic_override.strip():
        clean = topic_override.strip()
        slug = sic.normalize_fingerprint(f"custom-{month}")
        return {"slug": slug, "title": clean[:70], "question": clean}
    month_num = int(month.split("-")[1])
    return MONTHLY_STRATEGY_TOPICS[(month_num - 1) % len(MONTHLY_STRATEGY_TOPICS)]


def _load_project_snapshot(
    *,
    dataset_path: Path = DATASET_PATH,
    readme_path: Path = README_PATH,
) -> dict[str, Any]:
    stats: dict[str, Any] = {}
    themes: list[str] = []
    if dataset_path.is_file():
        ds = json.loads(dataset_path.read_text(encoding="utf-8"))
        stats = ds.get("stats", {}) if isinstance(ds, dict) else {}
        themes = [
            str(t.get("title") or t.get("slug") or "")
            for t in (ds.get("themes") or [])
            if isinstance(t, dict)
        ]
    principles = (
        sic.PRINCIPLES_PATH.read_text(encoding="utf-8")[:2400]
        if sic.PRINCIPLES_PATH.is_file()
        else ""
    )
    readme_head = (
        readme_path.read_text(encoding="utf-8")[:2000]
        if readme_path.is_file()
        else ""
    )
    return {
        "stats": stats,
        "themes": themes,
        "principles": principles,
        "readmeHead": readme_head,
    }


def _generate_with_llm(
    *,
    month: str,
    topic: dict[str, str],
    snapshot: dict[str, Any],
    backend: str,
    credential: str,
    model: str | None = None,
) -> tuple[str, str, dict[str, Any]]:
    prompt = f"""あなたは高等教育政策ログ「あらまし（aramashi.app）」の月次展望リサーチAI（レーンB）です。
日常のバグ修正ではなく、「そもそもあらましは政策ログだけでよいか」「メタな機能拡充や外部導線をどうすべきか」を
人間（メンテナー）が冷静に意思決定できる企画メモとして1本にまとめてください。

【対象月】{month}
【今月の問い】
タイトル案: {topic['title']}
中心の問い: {topic['question']}

【あらましの現状スナップショット】
収録統計: {json.dumps(snapshot['stats'], ensure_ascii=False)}
政策テーマ: {json.dumps(snapshot['themes'], ensure_ascii=False)}

【品質原則（抜粋）】
{snapshot['principles']}

【出力要件】
- 引き算の設計と「やらない選択肢」を必ず対等に評価すること。
- 事実・先行事例と、推測・提案を明確に分け、未確認のURLを捏造しないこと。
- 以下のJSONオブジェクトのみを出力すること（Markdownコードフェンスは不要）。

{{
  "title": "日本語の簡潔な企画タイトル（接頭辞不要、55文字以内）",
  "body": "## 1. 今月の中心問い\\n...\\n\\n## 2. 先行事例・外部状況の整理\\n...\\n\\n## 3. 選択肢とトレードオフ（やらない案を含む）\\n...\\n\\n## 4. あらましの原則との整合性・リスク\\n...\\n\\n## 5. 最小実験案（やるならどこから）\\n...\\n\\n## 6. メンテナーに判断してほしい論点（最大3点）\\n..."
}}
"""
    if backend == "gemini-api":
        parsed, meta = sic.call_gemini_api(
            prompt,
            credential,
            model=model or sic.DEFAULT_GEMINI_MODEL,
            enable_search=True,
            temperature=0.3,
        )
    elif backend == "agy":
        parsed, meta = sic.call_agy_cli(
            prompt,
            credential,
            model=model or sic.DEFAULT_AGY_MODEL,
        )
    else:
        raise ValueError(f"Unsupported backend: {backend}")

    title = str(parsed.get("title") or topic["title"]).strip()
    body = str(parsed.get("body") or "").strip()
    if not body:
        raise ValueError("LLM returned empty strategy body")
    return title, body, meta


def _build_template_fallback(month: str, topic: dict[str, str], snapshot: dict[str, Any]) -> tuple[str, str]:
    stats = snapshot.get("stats", {})
    body = (
        f"## 1. 今月の中心問い（{month}）\n"
        f"{topic['question']}\n\n"
        "## 2. 現状スナップショット\n"
        f"- 収録規模: {stats.get('councilCount', '?')} 会議体 / {stats.get('meetingCount', '?')} 会議 / "
        f"詳細整理 {stats.get('detailedCount', '?')} 回 / 資料 {stats.get('documentCount', '?')} 件\n"
        "- 現行は認証不要の静的サイト＋リモート MCP＋静的 JSON/Markdown 配信。\n\n"
        "## 3. 検討すべき選択肢（やらない案を含む）\n"
        "- **案A（現状維持・引き算重視）**：認証・サーバー状態を持たず、軽量な静的配信と一次資料リンクの信頼性に集中する。\n"
        "- **案B（最小の疎結合追加）**：既存の Cloudflare Workers や外部フォーム等を使い、本体を複雑化させずに必要最小限の入口だけ足す。\n"
        "- **案C（本格的なサービス拡張）**：アカウントや常時通知など状態を持つ機能へ踏み込む（保守・個人情報・セキュリティ責任が増加）。\n\n"
        "## 4. メンテナー確認ポイント\n"
        "1. このテーマは次四半期に検討する優先度があるか（不要なら Close）。\n"
        "2. 深掘りする場合、Web リサーチ付きで再実行するか、手元の対話セッションで設計を詰めるか。\n\n"
        "（※ LLM バックエンド未使用のテンプレートフォールバック出力です）"
    )
    return topic["title"], body


def build_strategy_manifest(
    *,
    month: str | None = None,
    topic_override: str | None = None,
    backend_requested: str = "auto",
    model: str | None = None,
    allow_template_fallback: bool = False,
    dataset_path: Path = DATASET_PATH,
    readme_path: Path = README_PATH,
) -> dict[str, Any]:
    target_month = month or sic.now_jst().strftime("%Y-%m")
    if not sic.MONTH_RE.match(target_month):
        raise ValueError(f"Invalid --month format (expected YYYY-MM): {target_month}")

    topic = pick_topic(target_month, topic_override=topic_override)
    snapshot = _load_project_snapshot(dataset_path=dataset_path, readme_path=readme_path)
    resolved_backend, credential = sic.resolve_llm_backend(backend_requested)

    issues: list[dict[str, Any]] = []
    skipped_reason: str | None = None
    llm_meta: dict[str, Any] | None = None

    title: str | None = None
    body: str | None = None

    if resolved_backend != "none" and credential:
        try:
            title, body, llm_meta = _generate_with_llm(
                month=target_month,
                topic=topic,
                snapshot=snapshot,
                backend=resolved_backend,
                credential=credential,
                model=model,
            )
        except Exception as exc:  # noqa: BLE001
            skipped_reason = f"llm_failed: {exc}"
    else:
        skipped_reason = "no_llm_backend_configured"

    if (not title or not body) and allow_template_fallback:
        title, body = _build_template_fallback(target_month, topic, snapshot)
        skipped_reason = None

    if title and body:
        fp = sic.normalize_fingerprint(f"strategy:{target_month}:{topic['slug']}")
        issues.append(
            sic.format_issue_payload(
                lane="strategy",
                area="area:strategy",
                fingerprint=fp,
                title=title,
                body=body,
                run_month=target_month,
                extra_meta={
                    "month": target_month,
                    "topicSlug": topic["slug"],
                    "llmMeta": llm_meta or {"backend": "template-fallback"},
                },
            )
        )

    manifest: dict[str, Any] = {
        "version": sic.MANIFEST_VERSION,
        "lane": "strategy",
        "month": target_month,
        "generatedAt": sic.now_jst().isoformat(timespec="seconds"),
        "backend": resolved_backend,
        "maxIssues": sic.LANE_RULES["strategy"]["max_issues"],
        "issues": issues,
    }
    if skipped_reason:
        manifest["skippedReason"] = skipped_reason

    validation_errors = sic.validate_manifest(manifest)
    if validation_errors:
        raise RuntimeError(f"Generated strategy manifest failed validation: {validation_errors}")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="あらまし レーンB：月次展望リサーチ（Read-Only）")
    parser.add_argument("--month", default=None, help="対象月 YYYY-MM（既定: 当月 JST）")
    parser.add_argument("--topic", default=None, help="今月の論点を明示指定")
    parser.add_argument(
        "--backend",
        choices=("auto", "gemini-api", "agy", "none"),
        default="auto",
        help="LLM バックエンド",
    )
    parser.add_argument("--model", default=None, help="LLMモデル名の上書き")
    parser.add_argument(
        "--allow-template-fallback",
        action="store_true",
        help="LLM未設定時でもテンプレート構成案を出力する（主にテスト・手動下書き用）",
    )
    parser.add_argument("--output", default="", help="マニフェストJSON出力先パス")
    args = parser.parse_args()

    manifest = build_strategy_manifest(
        month=args.month,
        topic_override=args.topic,
        backend_requested=args.backend,
        model=args.model,
        allow_template_fallback=args.allow_template_fallback,
    )
    rendered = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered, encoding="utf-8")
        print(
            f"[research_strategy] wrote {len(manifest['issues'])} strategy issue(s) "
            f"for {manifest['month']} to {out_path} (backend={manifest['backend']})"
        )
    else:
        print(rendered, end="")


if __name__ == "__main__":
    main()
