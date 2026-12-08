#!/usr/bin/env python3
"""
Safe Output Writer（Gatekeeper）：自己改善マニフェストの検証・重複排除・安全起票。

役割:
  1. Read-Only ジョブが出力した manifest JSON を厳格検証する（validate_manifest）。
     - 偽バナー、未無害化 @mention、複数マーカー、禁止ラベル、上限超過をすべて拒否。
  2. 同一レーンの既存オープン AI Issue（origin:ai-* ラベルでサーバー絞り込み全ページ取得）
     のみから fingerprint を抽出し、重複起票を防ぐ。
     ※ origin:human / origin:user-form 等の他者 Issue には一切触れず干渉しない。
     ※ ページ上限超過時は重複見逃しを防ぐため fail-closed で停止する。
  3. 既定は --dry-run。--apply が明示されたときのみ GitHub Issues API へ書き込む。
  4. --sync-labels で .github/labels.json のラベル色・説明を同期できる（こちらも既定 dry-run）。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import self_improve_common as sic  # noqa: E402


def publish_manifest(
    manifest: dict[str, Any],
    *,
    repo: str,
    token: str = "",
    apply: bool = False,
    open_issues_override: list[dict[str, Any]] | None = None,
    labels_spec_path: Path = sic.LABELS_SPEC_PATH,
    api_base: str = "https://api.github.com",
) -> dict[str, Any]:
    errors = sic.validate_manifest(manifest, labels_spec_path=labels_spec_path)
    if errors:
        raise ValueError(f"Manifest validation failed: {errors}")

    lane = str(manifest["lane"])
    expected_origin = sic.LANE_RULES[lane]["origin"]
    candidates: list[dict[str, Any]] = list(manifest.get("issues") or [])
    if not candidates:
        return {
            "lane": lane,
            "repo": repo,
            "apply": apply,
            "created": [],
            "skippedDuplicates": [],
            "status": "silent-no-issues",
        }

    if open_issues_override is not None:
        open_issues = open_issues_override
    elif token:
        # 対象レーンの origin ラベルでサーバー側絞り込みし、他者 Issue / PR によるページ消費を防ぐ
        open_issues = sic.fetch_open_issues(
            repo,
            token,
            labels=expected_origin,
            api_base=api_base,
        )
    else:
        if apply:
            raise RuntimeError("GITHUB_TOKEN is required when --apply is set")
        open_issues = []

    existing_fps = sic.extract_open_ai_fingerprints(open_issues, lane)

    created: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []

    for item in candidates:
        fp = str(item["fingerprint"])
        if fp in existing_fps:
            skipped.append({"fingerprint": fp, "title": str(item["title"]), "reason": "open_duplicate"})
            continue

        # 書き込み直前の最終ダブルチェック（バナー・マーカー・メンション・ラベルの安全再検証）
        labels = list(item["labels"])
        title = str(item["title"])
        body = str(item["body"])
        area = str(item["area"])

        if "status:ai-ready" in labels or "status:ai-in-progress" in labels:
            raise ValueError(f"Refusing to publish issue with execution label: {labels}")
        if lane == "strategy" and "status:no-auto-ai" not in labels:
            raise ValueError("Refusing to publish strategy issue without status:no-auto-ai")
        if sic.has_unneutralized_mention(title) or sic.has_unneutralized_mention(body):
            raise ValueError("Refusing to publish issue containing unneutralized @mention")
        if not body.startswith(f"{sic.build_banner(lane, area)}\n\n"):
            raise ValueError("Refusing to publish issue without canonical lane banner")
        if len(sic.MARKER_RE.findall(body)) != 1:
            raise ValueError("Refusing to publish issue without exactly one machine marker")

        if apply:
            res = sic.create_github_issue(
                repo,
                token,
                title=title,
                body=body,
                labels=labels,
                api_base=api_base,
            )
            created.append(
                {
                    "fingerprint": fp,
                    "title": title,
                    "labels": labels,
                    "number": res.get("number"),
                    "url": res.get("html_url"),
                }
            )
            existing_fps.add(fp)
        else:
            created.append(
                {
                    "fingerprint": fp,
                    "title": title,
                    "labels": labels,
                    "dryRun": True,
                }
            )
            existing_fps.add(fp)

    return {
        "lane": lane,
        "repo": repo,
        "apply": apply,
        "created": created,
        "skippedDuplicates": skipped,
        "status": "published" if apply else "dry-run",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="あらまし 自己改善 Safe Output Gatekeeper")
    parser.add_argument("--manifest", default="", help="検証・起票対象のマニフェスト JSON パス")
    parser.add_argument("--sync-labels", action="store_true", help=".github/labels.json を同期する")
    parser.add_argument(
        "--repo",
        default=os.environ.get("GITHUB_REPOSITORY", "gmoriki/aramashi"),
        help="対象 GitHub リポジトリ (owner/repo)",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="実際に GitHub API へ書き込む（未指定時は安全な dry-run）",
    )
    parser.add_argument(
        "--existing-issues-file",
        default="",
        help="オープン中 Issue 一覧のローカル JSON（テスト・オフライン検証用）",
    )
    args = parser.parse_args()

    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if not args.manifest and not args.sync_labels:
        parser.error("--manifest または --sync-labels のいずれかを指定してください")

    summary: dict[str, Any] = {}

    if args.sync_labels:
        if args.apply and not token:
            parser.error("--sync-labels --apply には GITHUB_TOKEN が必要です")
        summary["labels"] = sic.sync_github_labels(args.repo, token, apply=args.apply)

    if args.manifest:
        manifest_path = Path(args.manifest)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        open_override = None
        if args.existing_issues_file:
            open_override = json.loads(
                Path(args.existing_issues_file).read_text(encoding="utf-8")
            )
        summary["publish"] = publish_manifest(
            manifest,
            repo=args.repo,
            token=token,
            apply=args.apply,
            open_issues_override=open_override,
        )

    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
