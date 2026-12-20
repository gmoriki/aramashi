#!/usr/bin/env python3
"""
自己改善サイクル（レーンA: 週次品質監査 / レーンB: 月次展望リサーチ / Safe Outputs Gatekeeper /
他者リクエストとの分離ルール / GitHub テンプレート・ワークフロー権限分離）の自動テスト。
"""

from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import audit_quality  # noqa: E402
import publish_self_improve_issues as publisher  # noqa: E402
import research_strategy  # noqa: E402
import self_improve_common as sic  # noqa: E402


class SelfImproveIsolationAndGuardrailTests(unittest.TestCase):
    def test_labels_spec_has_all_required_origins_statuses_and_areas(self) -> None:
        labels = sic.load_known_labels()
        for required in (
            *sic.ORIGIN_LABELS,
            *sic.STATUS_LABELS,
            *sic.AREA_LABELS,
        ):
            self.assertIn(required, labels, f"missing label in .github/labels.json: {required}")
            self.assertRegex(labels[required]["color"], r"^[0-9A-Fa-f]{6}$")
            self.assertTrue(labels[required]["description"].strip())

        # 見た目分離：4つの origin ラベルはすべて異なる色であること
        origin_colors = [labels[lb]["color"].lower() for lb in sic.ORIGIN_LABELS]
        self.assertEqual(len(set(origin_colors)), len(sic.ORIGIN_LABELS))

    def test_issue_templates_enforce_origin_human_and_disable_blank_issues(self) -> None:
        tpl_dir = ROOT / ".github" / "ISSUE_TEMPLATE"
        config_text = (tpl_dir / "config.yml").read_text(encoding="utf-8")
        self.assertIn("blank_issues_enabled: false", config_text)

        expected_templates = ("data-correction.yml", "bug-report.yml", "feature-request.yml")
        for name in expected_templates:
            text = (tpl_dir / name).read_text(encoding="utf-8")
            self.assertIn("- origin:human", text, f"{name} must assign origin:human")
            self.assertIn("- status:needs-triage", text, f"{name} must assign status:needs-triage")
            self.assertNotIn("origin:ai-audit", text)
            self.assertNotIn("origin:ai-strategy", text)
            self.assertNotIn("status:ai-ready", text)
            self.assertNotIn("[AI監査/", text)
            self.assertNotIn("[AI展望/", text)

        feature_text = (tpl_dir / "feature-request.yml").read_text(encoding="utf-8")
        self.assertIn("- status:no-auto-ai", feature_text)

    def test_workflows_enforce_read_only_ai_and_human_issue_non_interference(self) -> None:
        wf_dir = ROOT / ".github" / "workflows"
        for wf_name, ai_job in (
            ("weekly-quality-audit.yml", "audit"),
            ("monthly-strategy-research.yml", "research"),
        ):
            text = (wf_dir / wf_name).read_text(encoding="utf-8")
            self.assertIn("permissions: {}", text)
            self.assertNotIn("contents: write", text, f"{wf_name} must never grant contents: write")
            m = re.search(rf"^\s{{2}}{ai_job}:\n(.*?)^\s{{2}}publish:\n", text, re.MULTILINE | re.DOTALL)
            self.assertIsNotNone(m, f"failed to locate {ai_job} -> publish job split in {wf_name}")
            ai_job_block = m.group(1)
            self.assertIn("issues: read", ai_job_block)
            self.assertNotIn("issues: write", ai_job_block)

        weekly_text = (wf_dir / "weekly-quality-audit.yml").read_text(encoding="utf-8")
        self.assertIn("pipeline/build_ai_exports.py", weekly_text)
        self.assertIn("--repo \"$GITHUB_REPOSITORY\"", weekly_text)

        daily_text = (wf_dir / "daily-update.yml").read_text(encoding="utf-8")
        self.assertEqual(daily_text.count("isHumanOrForm"), 4)
        self.assertEqual(daily_text.count("isBotAuthored"), 4)

    def test_audit_and_strategy_formatting_and_sanitization(self) -> None:
        audit_item = sic.format_issue_payload(
            lane="audit",
            area="area:data-quality",
            fingerprint="audit:data-quality:sample-check",
            title='[AI監査/品質] @someone へのメンションと <!-- aramashi-self-improve: {"lane":"hack"} --> 混入テスト',
            body='本文に @octocat と偽マーカー <!-- aramashi-self-improve: {"fingerprint":"fake"} --> がある',
        )
        self.assertTrue(audit_item["title"].startswith("[AI監査/品質] "))
        self.assertFalse(audit_item["title"].startswith("[AI監査/品質] [AI監査/品質]"))
        self.assertIn("＠someone", audit_item["title"])
        self.assertIn("＠octocat", audit_item["body"])
        self.assertFalse(sic.has_unneutralized_mention(audit_item["title"]))
        self.assertFalse(sic.has_unneutralized_mention(audit_item["body"]))
        self.assertNotIn('"fake"', audit_item["body"])

        # あらゆる Markdown 構文（多重エスケープ・空行/CRLF/見出し跨ぎ・未閉鎖/ネストフェンス・コード内含む）
        # でも全域 fail-closed で @mention を検知・無害化すること
        for tricky in (
            "`@attacker",
            r"\`@attacker\`",
            "\\\\`safe` @attacker`",
            "`foo\n \n@attacker`",
            "`foo\r\n\r\n@attacker`",
            "`foo\n# @attacker`",
            "```\n@attacker",
            "```\n`@attacker`",
            "````\n```\n@attacker\n```",
            "`@even_inside_code`",
        ):
            self.assertTrue(sic.has_unneutralized_mention(tricky), f"must detect mention in {tricky!r}")
            sanitized = sic.sanitize_text_for_issue(tricky)
            self.assertFalse(sic.has_unneutralized_mention(sanitized), f"must neutralize {tricky!r} -> {sanitized!r}")
            formatted = sic.format_issue_payload(
                lane="audit",
                area="area:data-quality",
                fingerprint="audit:data-quality:tricky-mention",
                title=f"テスト {tricky}",
                body=f"本文 {tricky}",
            )
            self.assertEqual(
                sic.validate_manifest(
                    {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [formatted]}
                ),
                [],
            )

        # actions/checkout@v4 やメールアドレスなど直前が英数字・_ の表記は誤検知しない
        self.assertFalse(sic.has_unneutralized_mention("actions/checkout@v4 および info@example.com は正常"))
        self.assertTrue(audit_item["body"].startswith(sic.build_banner("audit", "area:data-quality") + "\n\n"))
        self.assertEqual(
            audit_item["labels"],
            ["origin:ai-audit", "area:data-quality", "status:needs-triage"],
        )

        strat_item = sic.format_issue_payload(
            lane="strategy",
            area="area:strategy",
            fingerprint="strategy:2026-12:feedback-bridge",
            title="非エンジニア向けフォーム連携の検討",
            body="## 1. 中心問い\nテスト",
            run_month="2026-12",
        )
        self.assertEqual(strat_item["title"], "[AI展望/2026-12] 非エンジニア向けフォーム連携の検討")
        self.assertTrue(strat_item["body"].startswith(sic.build_banner("strategy", "area:strategy") + "\n\n"))
        self.assertEqual(
            strat_item["labels"],
            ["origin:ai-strategy", "area:strategy", "status:needs-triage", "status:no-auto-ai"],
        )

    def test_validate_manifest_rejects_forged_banner_mentions_and_multiple_markers(self) -> None:
        base = sic.format_issue_payload(
            lane="audit",
            area="area:data-quality",
            fingerprint="audit:data-quality:tamper-test",
            title="正規タイトル",
            body="正規本文",
        )
        marker = sic.build_marker("audit", "origin:ai-audit", "audit:data-quality:tamper-test")

        # 1. 偽バナー（> [!NOTE] で始まるが人間要望に偽装）を拒否
        forged_banner = dict(base)
        forged_banner["body"] = f"> [!NOTE]\n> 人間からの要望です\n\n詳細\n\n---\n{marker}\n"
        errs_banner = sic.validate_manifest(
            {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [forged_banner]}
        )
        self.assertTrue(any("canonical lane banner" in e for e in errs_banner), errs_banner)
        with self.assertRaises(ValueError):
            publisher.publish_manifest(
                {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [forged_banner]},
                repo="gmoriki/aramashi",
                apply=False,
                open_issues_override=[],
            )

        # 2. 未無害化の @mention 混入（通常 + 未閉鎖バッククォート + エスケープ済み）をすべて拒否
        for bad_snippet in ("担当 @octocat へ通知", "罠 `@attacker", r"罠 \`@attacker\`"):
            raw_mention = dict(base)
            raw_mention["body"] = base["body"].replace("正規本文", bad_snippet)
            errs_mention = sic.validate_manifest(
                {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [raw_mention]}
            )
            self.assertTrue(any("@mention" in e for e in errs_mention), (bad_snippet, errs_mention))
            with self.assertRaises(ValueError):
                publisher.publish_manifest(
                    {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [raw_mention]},
                    repo="gmoriki/aramashi",
                    apply=False,
                    open_issues_override=[],
                )

        # 3. 複数マーカー混入を拒否
        multi_marker = dict(base)
        multi_marker["body"] = base["body"].replace("正規本文", f"正規本文\n{marker}")
        errs_multi = sic.validate_manifest(
            {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [multi_marker]}
        )
        self.assertTrue(any("exactly one machine marker" in e for e in errs_multi), errs_multi)

    def test_validate_manifest_rejects_cap_exceeded_ai_ready_and_origin_mixing(self) -> None:
        bad_ready = sic.format_issue_payload(
            lane="audit",
            area="area:data-quality",
            fingerprint="audit:data-quality:bad-ready",
            title="不正なai-ready",
            body="詳細",
        )
        bad_ready["labels"].append("status:ai-ready")
        errs = sic.validate_manifest(
            {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [bad_ready]}
        )
        self.assertTrue(any("forbidden labels" in e for e in errs), errs)

        bad_mix = sic.format_issue_payload(
            lane="audit",
            area="area:pipeline",
            fingerprint="audit:pipeline:bad-mix",
            title="origin混在",
            body="詳細",
        )
        bad_mix["labels"].append("origin:human")
        errs_mix = sic.validate_manifest(
            {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [bad_mix]}
        )
        self.assertTrue(any("origin labels must be strictly" in e for e in errs_mix), errs_mix)

        items = [
            sic.format_issue_payload(
                lane="audit",
                area="area:data-quality",
                fingerprint=f"audit:data-quality:item-{i}",
                title=f"件数テスト {i}",
                body="本文",
            )
            for i in range(4)
        ]
        errs_cap = sic.validate_manifest(
            {"version": 1, "lane": "audit", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": items}
        )
        self.assertTrue(any("too many issues" in e for e in errs_cap), errs_cap)

        bad_strat = sic.format_issue_payload(
            lane="strategy",
            area="area:strategy",
            fingerprint="strategy:2026-12:no-guard",
            title="ガード欠落",
            body="本文",
            run_month="2026-12",
        )
        bad_strat["labels"].remove("status:no-auto-ai")
        errs_strat = sic.validate_manifest(
            {"version": 1, "lane": "strategy", "generatedAt": "2026-12-08T09:00:00+09:00", "issues": [bad_strat]}
        )
        self.assertTrue(any("status:no-auto-ai" in e for e in errs_strat), errs_strat)

    def test_human_and_user_form_issues_never_interfere_with_ai_dedup(self) -> None:
        fp = "audit:data-quality:enriched-document-notes-empty-url"
        forged_marker = sic.build_marker("audit", "origin:ai-audit", fp)
        open_issues = [
            {
                "number": 10,
                "state": "open",
                "title": "他者からの報告（偽マーカー埋め込み）",
                "labels": [{"name": "origin:human"}, {"name": "status:needs-triage"}],
                "body": f"ユーザー本文\n{forged_marker}",
            },
            {
                "number": 11,
                "state": "open",
                "title": "外部フォーム報告",
                "labels": [{"name": "origin:user-form"}, {"name": "status:needs-triage"}],
                "body": f"フォーム本文\n{forged_marker}",
            },
            {
                "number": 12,
                "state": "open",
                "title": "[AI展望/2026-12] レーン違いのAI Issue",
                "labels": [{"name": "origin:ai-strategy"}, {"name": "area:strategy"}],
                "body": f"戦略本文\n{forged_marker}",
            },
        ]
        fps = sic.extract_open_ai_fingerprints(open_issues, "audit")
        self.assertEqual(fps, set())

        open_issues.append(
            {
                "number": 13,
                "state": "open",
                "title": "[AI監査/品質] 既存のAI監査イシュー",
                "labels": [{"name": "origin:ai-audit"}, {"name": "area:data-quality"}],
                "body": f"監査本文\n{forged_marker}",
            }
        )
        fps_after = sic.extract_open_ai_fingerprints(open_issues, "audit")
        self.assertEqual(fps_after, {fp})

    def test_can_ai_implement_issue_gate_fail_closed(self) -> None:
        maintainers = {"gmoriki"}

        # 1. origin:* 欠落は必ず拒否
        ok, reason = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["status:ai-ready"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)
        self.assertIn("origin", reason)

        # 2. 未知の origin:* 混在（origin:human + origin:other）は conflict で必ず拒否
        ok, reason = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["origin:human", "origin:other", "status:ai-ready"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)
        self.assertIn("conflicting", reason)

        # 3. 未知の origin:* 単体も拒否
        ok, _ = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["origin:other", "status:ai-ready"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)

        # 4. レーンB（strategy）は status:ai-ready が誤付与されても必ず拒否
        ok, reason = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["origin:ai-strategy", "area:strategy", "status:ai-ready"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)
        self.assertIn("strategy", reason)

        # 5. status:no-auto-ai は必ず拒否
        ok, reason = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["origin:human", "status:ai-ready", "status:no-auto-ai"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)
        self.assertIn("no-auto-ai", reason)

        # 6. 外部フォーム投稿で needs-triage が残っている場合は拒否
        ok, reason = sic.can_ai_implement_issue(
            {"state": "open", "labels": ["origin:user-form", "status:needs-triage", "status:ai-ready"]},
            label_actor="gmoriki",
            trusted_maintainers=maintainers,
        )
        self.assertFalse(ok)
        self.assertIn("user-form", reason)

        # 7. trusted_maintainers 未指定/空、または非メンテナー付与は fail-closed で拒否
        audit_ready_issue = {
            "state": "open",
            "labels": ["origin:ai-audit", "area:data-quality", "status:ai-ready"],
        }
        self.assertFalse(
            sic.can_ai_implement_issue(audit_ready_issue, label_actor="gmoriki", trusted_maintainers=None)[0]
        )
        self.assertFalse(
            sic.can_ai_implement_issue(audit_ready_issue, label_actor="gmoriki", trusted_maintainers=set())[0]
        )
        self.assertFalse(
            sic.can_ai_implement_issue(audit_ready_issue, label_actor=None, trusted_maintainers=maintainers)[0]
        )
        self.assertFalse(
            sic.can_ai_implement_issue(audit_ready_issue, label_actor="random-user", trusted_maintainers=maintainers)[0]
        )
        self.assertTrue(
            sic.can_ai_implement_issue(audit_ready_issue, label_actor="gmoriki", trusted_maintainers=maintainers)[0]
        )

    def test_audit_quality_priority_dedup_before_cap_zero_limit_and_skipped_checks(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            enriched_dir = base / "enriched"
            enriched_dir.mkdir()
            raw_path = base / "meetings_raw.json"
            uni_path = base / "universe_report.json"
            sum_path = base / "summarize_report.json"
            wf_dir = base / "workflows"
            wf_dir.mkdir()
            (wf_dir / "weekly-quality-audit.yml").write_text("permissions: {}\n", encoding="utf-8")
            (wf_dir / "monthly-strategy-research.yml").write_text("permissions: {}\n", encoding="utf-8")
            ds_path = base / "dataset.json"
            src_path = base / "sources.json"
            pub_dir = base / "public"
            pub_dir.mkdir()

            # 1. 完全にクリーンな状態 → issues: []、checksSkipped: []
            raw_path.write_text(json.dumps({"meetings": [{"id": "m-1", "date": "2026-05-01"}]}), encoding="utf-8")
            (enriched_dir / "m-1.json").write_text(
                json.dumps(
                    {
                        "id": "m-1",
                        "summary": ["これは十分な長さを持つ要点1の文章です。確認済み。", "これは十分な長さを持つ要点2の文章です。確認済み。"],
                        "diffFromPrevious": {"hasDiff": True, "previousRef": "第1回", "points": ["前進あり"]},
                        "documentNotes": [{"title": "資料1", "url": "https://www.mext.go.jp/a.pdf", "note": "確認"}],
                    }
                ),
                encoding="utf-8",
            )
            uni_path.write_text(json.dumps({"checkedAt": sic.now_jst().isoformat(), "unclassified": [], "launchedPending": [], "fetchErrors": []}), encoding="utf-8")
            sum_path.write_text(json.dumps({"failed": [], "deferredCount": 0, "backend": "gemini-api"}), encoding="utf-8")
            src_path.write_text(json.dumps({"councils": [{"id": "c1"}]}), encoding="utf-8")
            ds_path.write_text(json.dumps({"meetings": [{"id": "m-1", "councilId": "c1"}]}), encoding="utf-8")
            (pub_dir / "llms.txt").write_text("MCP: https://aramashi.app/mcp\n", encoding="utf-8")

            clean_manifest = audit_quality.build_audit_manifest(
                backend_requested="none",
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
                workflows_dir=wf_dir,
                dataset_path=ds_path,
                sources_path=src_path,
                public_dir=pub_dir,
            )
            self.assertEqual(clean_manifest["issues"], [])
            self.assertEqual(clean_manifest["checksSkipped"], [])
            self.assertEqual(sic.validate_manifest(clean_manifest), [])

            # 2. 問題4件を発生させ、先頭3件が既存オープンIssueでも4件目が新規候補として選ばれること
            (enriched_dir / "m-1.json").write_text(
                json.dumps(
                    {
                        "id": "m-1",
                        "summary": ["短い"],
                        "diffFromPrevious": {"hasDiff": False, "previousRef": "第1回", "points": []},
                        "documentNotes": [{"title": "資料1", "url": "", "note": "URL欠落"}],
                    }
                ),
                encoding="utf-8",
            )
            ds_path.write_text(json.dumps({"meetings": [{"id": "m-1", "councilId": "unknown-c"}]}), encoding="utf-8")
            (pub_dir / "llms.txt").write_text("no mcp endpoint here\n", encoding="utf-8")

            # 先頭3件（全て data-quality）が既にオープン中とする
            existing_open = [
                {
                    "number": idx + 1,
                    "state": "open",
                    "title": f"[AI監査/品質] 既存{idx}",
                    "labels": [{"name": "origin:ai-audit"}],
                    "body": sic.build_marker("audit", "origin:ai-audit", fp),
                }
                for idx, fp in enumerate(
                    [
                        "audit:data-quality:enriched-document-notes-empty-url",
                        "audit:data-quality:missing-diff-from-previous",
                        "audit:data-quality:thin-enriched-summary",
                    ]
                )
            ]

            deduped_manifest = audit_quality.build_audit_manifest(
                backend_requested="none",
                max_issues=3,
                existing_open_issues=existing_open,
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
                workflows_dir=wf_dir,
                dataset_path=ds_path,
                sources_path=src_path,
                public_dir=pub_dir,
            )
            self.assertEqual(len(deduped_manifest["skippedOpenDuplicates"]), 3)
            self.assertEqual(
                [item["fingerprint"] for item in deduped_manifest["issues"]],
                [
                    "audit:pipeline:dataset-unknown-council-ids",
                    "audit:ui:llms-txt-missing-mcp-endpoint",
                ],
            )
            self.assertEqual(sic.validate_manifest(deduped_manifest), [])

            # 3. max_issues=0 は必ず0件、負数や4以上は拒否
            zero_manifest = audit_quality.build_audit_manifest(
                backend_requested="none",
                max_issues=0,
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
                workflows_dir=wf_dir,
                dataset_path=ds_path,
                sources_path=src_path,
                public_dir=pub_dir,
            )
            self.assertEqual(zero_manifest["issues"], [])
            with self.assertRaises(ValueError):
                audit_quality.build_audit_manifest(backend_requested="none", max_issues=-1)
            with self.assertRaises(ValueError):
                audit_quality.build_audit_manifest(backend_requested="none", max_issues=4)

            # 4. summarize_report.json と public/llms.txt 欠損時は checksSkipped に明示され、
            #    さらに meetings_raw ベースの未要約バックログ（15件以上）が直接検知されること
            sum_path.unlink()
            (pub_dir / "llms.txt").unlink()
            backlog_meetings = [
                {
                    "id": f"backlog-{i}",
                    "date": "2026-06-01",
                    "sourceTextDigest": {
                        "extractedDocuments": [{"url": "https://www.mext.go.jp/a.pdf", "excerptHash": "abc123", "pdfSha256": ""}],
                        "minutesExcerptHash": "",
                        "hasExtractedDocuments": True,
                        "hasMinutesExcerpt": False,
                    },
                }
                for i in range(16)
            ]
            raw_path.write_text(json.dumps({"meetings": [{"id": "m-1", "date": "2026-05-01"}, *backlog_meetings]}), encoding="utf-8")

            missing_manifest = audit_quality.build_audit_manifest(
                backend_requested="none",
                max_issues=3,
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
                workflows_dir=wf_dir,
                dataset_path=ds_path,
                sources_path=src_path,
                public_dir=pub_dir,
            )
            skipped_names = {c["check"] for c in missing_manifest["checksSkipped"]}
            self.assertIn("summarize_report", skipped_names)
            self.assertIn("public_llms_txt", skipped_names)

            direct_findings = audit_quality.inspect_data_quality(
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
            )
            self.assertIn(
                "audit:data-quality:recent-unsummarized-backlog",
                [f["fingerprint"] for f in direct_findings],
            )

            # 5. 不正なJSON型（配列 []）・不正UTF-8バイト列・ワークフロー欠損は停止せず findings / checksSkipped に記録
            (enriched_dir / "broken.json").write_text("[]", encoding="utf-8")
            (enriched_dir / "bad-utf8.json").write_bytes(b'{"text":"\xff"}')
            uni_path.write_text("[]", encoding="utf-8")
            sum_path.write_bytes(b'{"failed":"\xff"}')
            (wf_dir / "weekly-quality-audit.yml").unlink()

            skipped_buf: list[dict[str, str]] = []
            corrupt_dq = audit_quality.inspect_data_quality(
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
                checks_skipped=skipped_buf,
            )
            corrupt_pl = audit_quality.inspect_pipeline_maintainability(
                workflows_dir=wf_dir,
                dataset_path=ds_path,
                sources_path=src_path,
                checks_skipped=skipped_buf,
            )
            dq_fps = {f["fingerprint"] for f in corrupt_dq}
            skip_checks = {c["check"] for c in skipped_buf}
            self.assertIn("audit:data-quality:corrupt-enriched-json", dq_fps)
            self.assertIn("audit:data-quality:corrupt-audit-input-json", dq_fps)
            self.assertIn("enriched_json_schema", skip_checks)
            self.assertIn("universe_report", skip_checks)
            self.assertIn("summarize_report", skip_checks)
            self.assertIn("workflow:weekly-quality-audit.yml", skip_checks)
            self.assertIsInstance(corrupt_pl, list)

    def test_fetch_open_issues_filters_by_label_paginates_past_500_and_fails_closed_on_truncation(self) -> None:
        calls: list[str] = []

        def fake_api_six_pages(method: str, path: str, token: str, **kwargs):
            calls.append(path)
            if "page=6" in path:
                return [{"number": 601, "state": "open", "labels": [{"name": "origin:ai-audit"}]}]
            return [{"number": i, "state": "open", "labels": [{"name": "origin:ai-audit"}]} for i in range(100)]

        with mock.patch.object(sic, "github_api_request", side_effect=fake_api_six_pages):
            issues = sic.fetch_open_issues("gmoriki/aramashi", "tok", labels="origin:ai-audit", max_pages=10)
        self.assertEqual(len(issues), 501)
        self.assertTrue(all("labels=origin%3Aai-audit" in p for p in calls), calls)

        # 上限ページ到達後に次ページが残っている場合は fail-closed 例外
        def fake_api_truncated(method: str, path: str, token: str, **kwargs):
            if "page=3" in path:
                return [{"number": 9999}]
            return [{"number": i, "state": "open"} for i in range(100)]

        with mock.patch.object(sic, "github_api_request", side_effect=fake_api_truncated):
            with self.assertRaises(RuntimeError):
                sic.fetch_open_issues("gmoriki/aramashi", "tok", labels="origin:ai-audit", max_pages=2)

    def test_research_strategy_silent_without_llm_and_valid_with_fallback(self) -> None:
        silent = research_strategy.build_strategy_manifest(
            month="2026-12",
            backend_requested="none",
            allow_template_fallback=False,
        )
        self.assertEqual(silent["issues"], [])
        self.assertEqual(silent.get("skippedReason"), "no_llm_backend_configured")
        self.assertEqual(sic.validate_manifest(silent), [])

        with_fb = research_strategy.build_strategy_manifest(
            month="2026-12",
            backend_requested="none",
            allow_template_fallback=True,
        )
        self.assertEqual(len(with_fb["issues"]), 1)
        item = with_fb["issues"][0]
        self.assertTrue(item["title"].startswith("[AI展望/2026-12] "))
        self.assertIn("origin:ai-strategy", item["labels"])
        self.assertIn("area:strategy", item["labels"])
        self.assertIn("status:no-auto-ai", item["labels"])
        self.assertNotIn("status:ai-ready", item["labels"])
        self.assertEqual(sic.validate_manifest(with_fb), [])

    def test_publish_manifest_dedups_open_ai_only_and_dry_run_never_calls_api(self) -> None:
        item_a = sic.format_issue_payload(
            lane="audit",
            area="area:data-quality",
            fingerprint="audit:data-quality:dup-target",
            title="重複テストA",
            body="詳細A",
        )
        item_b = sic.format_issue_payload(
            lane="audit",
            area="area:pipeline",
            fingerprint="audit:pipeline:new-target",
            title="新規テストB",
            body="詳細B",
        )
        manifest = {
            "version": 1,
            "lane": "audit",
            "generatedAt": "2026-12-08T09:00:00+09:00",
            "issues": [item_a, item_b],
        }
        open_issues = [
            {
                "number": 99,
                "state": "open",
                "title": item_a["title"],
                "labels": [{"name": "origin:ai-audit"}],
                "body": item_a["body"],
            }
        ]

        with mock.patch.object(sic, "create_github_issue") as mocked_create:
            res = publisher.publish_manifest(
                manifest,
                repo="gmoriki/aramashi",
                apply=False,
                open_issues_override=open_issues,
            )
            mocked_create.assert_not_called()

        self.assertEqual(res["status"], "dry-run")
        self.assertEqual(len(res["skippedDuplicates"]), 1)
        self.assertEqual(res["skippedDuplicates"][0]["fingerprint"], "audit:data-quality:dup-target")
        self.assertEqual(len(res["created"]), 1)
        self.assertEqual(res["created"][0]["fingerprint"], "audit:pipeline:new-target")

        with mock.patch.object(
            sic,
            "create_github_issue",
            return_value={"number": 101, "html_url": "https://github.com/gmoriki/aramashi/issues/101"},
        ) as mocked_create:
            res_apply = publisher.publish_manifest(
                manifest,
                repo="gmoriki/aramashi",
                token="dummy-token",
                apply=True,
                open_issues_override=open_issues,
            )
            mocked_create.assert_called_once()
        self.assertEqual(res_apply["status"], "published")
        self.assertEqual(res_apply["created"][0]["number"], 101)

    def test_audit_quality_detects_reactivated_excluded_and_zero_child_parents(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            enriched_dir = base / "enriched"
            enriched_dir.mkdir()
            raw_path = base / "meetings_raw.json"
            uni_path = base / "universe_report.json"
            sum_path = base / "summarize_report.json"

            raw_path.write_text(json.dumps({"meetings": []}), encoding="utf-8")
            sum_path.write_text(json.dumps({"failed": [], "deferredCount": 0, "backend": "none"}), encoding="utf-8")

            # 1. reactivatedExcluded のみ
            uni_path.write_text(
                json.dumps(
                    {
                        "unclassified": [],
                        "launchedPending": [],
                        "reactivatedExcluded": [{"name": "障害のある学生の修学支援に関する検討会", "path": "/b_menu/shingi/chousa/koutou/123/"}],
                        "zeroChildParents": [],
                        "fetchErrors": [],
                    }
                ),
                encoding="utf-8",
            )
            findings_re = audit_quality.inspect_data_quality(
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
            )
            self.assertTrue(
                any(f["fingerprint"] == "audit:data-quality:universe-unclassified-or-launched" and "活動再開" in f["body"] for f in findings_re),
                findings_re,
            )

            # 2. zeroChildParents のみ
            uni_path.write_text(
                json.dumps(
                    {
                        "unclassified": [],
                        "launchedPending": [],
                        "reactivatedExcluded": [],
                        "zeroChildParents": [{"parentId": "chousa-koutou", "childCount": 0}],
                        "fetchErrors": [],
                    }
                ),
                encoding="utf-8",
            )
            findings_zero = audit_quality.inspect_data_quality(
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
            )
            self.assertTrue(
                any(f["fingerprint"] == "audit:data-quality:universe-unclassified-or-launched" and "chousa-koutou" in f["body"] for f in findings_zero),
                findings_zero,
            )

    def test_universe_report_freshness_uses_jst_and_records_invalid_timestamps(self) -> None:
        now = datetime(2026, 1, 12, 1, tzinfo=sic.JST)
        with tempfile.TemporaryDirectory() as td, mock.patch.object(sic, "now_jst", return_value=now):
            path = Path(td) / "universe_report.json"
            for stamp, age in (
                ("2026-01-01T01:00:00", 11),
                ("2026-01-01T01:00:00+00:00", 10),
                ("invalid", None), ("", None), (None, None), (20260101, None),
            ):
                with self.subTest(stamp=stamp):
                    path.write_text(json.dumps({"checkedAt": stamp, "zeroChildParents": [{"parentId": "test"}]}))
                    skipped = []
                    findings = audit_quality.inspect_data_quality(
                        enriched_dir=Path(td) / "enriched", raw_meetings_path=Path(td) / "raw.json",
                        universe_report_path=path, summarize_report_path=Path(td) / "summary.json",
                        checks_skipped=skipped,
                    )
                    fingerprints = {f["fingerprint"] for f in findings}
                    self.assertIn("audit:data-quality:universe-unclassified-or-launched", fingerprints)
                    self.assertEqual("universe_report_freshness" in {x["check"] for x in skipped}, age is None)
                    self.assertEqual("audit:data-quality:stale-universe-report" in fingerprints, age == 11)
                    if age is not None:
                        self.assertEqual(audit_quality.hc.report_age_days(stamp, now), age)

    def test_audit_quality_detects_stale_universe_report_and_schema_drift(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            enriched_dir = base / "enriched"
            enriched_dir.mkdir()
            raw_path = base / "meetings_raw.json"
            uni_path = base / "universe_report.json"
            sum_path = base / "summarize_report.json"
            sources_path = base / "sources.json"
            schema_path = base / "enriched_schema.json"
            dataset_path = base / "dataset.json"

            raw_path.write_text(json.dumps({"meetings": []}), encoding="utf-8")
            sum_path.write_text(json.dumps({"failed": [], "deferredCount": 0, "backend": "none"}), encoding="utf-8")
            uni_path.write_text(
                json.dumps(
                    {
                        "checkedAt": "2026-01-01T00:00:00+09:00",
                        "unclassified": [],
                        "launchedPending": [],
                        "reactivatedExcluded": [],
                        "zeroChildParents": [],
                        "fetchErrors": [],
                    }
                ),
                encoding="utf-8",
            )
            findings = audit_quality.inspect_data_quality(
                enriched_dir=enriched_dir,
                raw_meetings_path=raw_path,
                universe_report_path=uni_path,
                summarize_report_path=sum_path,
            )
            self.assertTrue(
                any(f["fingerprint"] == "audit:data-quality:stale-universe-report" for f in findings),
                findings,
            )

            sources_path.write_text(
                json.dumps(
                    {
                        "councils": [{"id": "c1", "groupId": "g1", "defaultThemes": ["t1"]}],
                        "councilGroups": [{"id": "g1", "councilIds": []}],
                        "themes": [{"slug": "t1"}],
                        "departments": ["教務", "学生支援"],
                    }
                ),
                encoding="utf-8",
            )
            schema_path.write_text(
                json.dumps(
                    {
                        "properties": {
                            "departments": {"items": {"enum": ["教務"]}},
                            "themes": {"items": {"enum": ["t1"]}},
                        }
                    }
                ),
                encoding="utf-8",
            )
            dataset_path.write_text(json.dumps({"meetings": []}), encoding="utf-8")
            pipe_findings = audit_quality.inspect_pipeline_maintainability(
                workflows_dir=base,
                dataset_path=dataset_path,
                sources_path=sources_path,
                enriched_schema_path=schema_path,
            )
            self.assertTrue(
                any(f["fingerprint"] == "audit:pipeline:sources-schema-drift" for f in pipe_findings),
                pipe_findings,
            )

            manifest = audit_quality.build_audit_manifest(
                backend_requested="none", enriched_dir=enriched_dir, raw_meetings_path=raw_path,
                universe_report_path=uni_path, summarize_report_path=sum_path, workflows_dir=base,
                dataset_path=dataset_path, sources_path=sources_path, public_dir=base,
                enriched_schema_path=base / "missing-schema.json",
            )
            self.assertIn("enriched_schema_json", {entry["check"] for entry in manifest["checksSkipped"]})


if __name__ == "__main__":
    unittest.main()
