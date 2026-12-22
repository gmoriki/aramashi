"""LLM応答の検査（llm_guard）と、壊れた1件だけを保留して残りを公開する処理の回帰テスト。通信はしない。"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_dataset  # noqa: E402
import document_notes  # noqa: E402
import health_check  # noqa: E402
import llm_guard  # noqa: E402
import summarize  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SOURCES = json.loads((ROOT / "pipeline" / "sources.json").read_text(encoding="utf-8"))
HUMAN_KEYS = ("curated", "primarySourceVerification")
CANARY = "CANARY-7731 @octocat ![x](https://attacker.example/p.png)"


def good(**over: object) -> dict:
    return {
        "headline": "見出し", "summary": ["要点"], "phase": SOURCES["phases"][0], "themes": [SOURCES["themes"][0]["slug"]],
        "departments": [SOURCES["departments"][0]], "targetInstitutions": [], "targetAttrs": [],
        "actionItems": [{"dept": SOURCES["departments"][0], "action": "確認する", "deadline": "随時"}],
        "diffFromPrevious": {"hasDiff": False, "previousRef": "", "points": []},
        "documentNotes": [{"title": "資料1", "url": "https://www.mext.go.jp/a.pdf", "note": "要点"}],
        "minutesHighlights": ["論点"], **over,
    }


BROKEN = {
    "phase_list": {"phase": ["a"]},
    "theme_dict": {"themes": [{"slug": "x"}]},
    "notes_str": {"documentNotes": ["資料1の要点"]},
    "notes_dict": {"documentNotes": {"a": 1}},
    "minutes_obj": {"minutesHighlights": [{"point": "論点"}]},
    "minutes_str": {"minutesHighlights": "論点"},
    "dept_obj": {"departments": [{"name": "教務"}]},
    "dept_unknown": {"departments": ["存在しない部署"]},
    "diff_list": {"diffFromPrevious": ["変化"]},
    "diff_null": {"diffFromPrevious": None},
    "diff_points_str": {"diffFromPrevious": {"hasDiff": True, "previousRef": "", "points": "変化"}},
    "diff_evidence": {"diffFromPrevious": {"hasDiff": True, "previousRef": 3, "points": ["a", 1], "evidence": [1, {"pointIndex": True}]}},
    "action_null": {"actionItems": [{"dept": None, "action": "確認", "deadline": 5}]},
    "action_str": {"actionItems": ["確認する"]},
    "summary_mixed": {"summary": ["要点", 5, "", None]},
    "headline_list": {"headline": ["a"]},
    "surrogate": {"headline": "見出し\ud800", "summary": ["要点\udfff", "\ud800", "\x00"]},
    "control": {"minutesHighlights": ["論点\x0b\x00"], "actionItems": [{"dept": SOURCES["departments"][0], "action": "確認\x1b", "deadline": "\x07"}]},
    "missing": {"departments": None, "minutesHighlights": None, "actionItems": None, "documentNotes": None},
}


class CleanTest(unittest.TestCase):
    def test_repaired_output_stays_clean_when_read_back(self) -> None:
        """直して保存した要約が、翌日の読み直しでまた不正と数えられない。"""
        action = good()["actionItems"][0]
        cases = {**BROKEN, "dept_other": {"actionItems": [{**action, "dept": "架空の部署"}]},
                 "dept_absent": {"actionItems": [{"action": "確認する"}]}}
        checked = 0
        for name, over in cases.items():
            clean, problems = llm_guard.clean_enriched(good(**over), SOURCES)
            if clean is None:
                continue
            with self.subTest(name):
                self.assertTrue(problems)
                self.assertEqual(llm_guard.clean_enriched(clean, SOURCES, saved=True), (clean, []))
                checked += 1
        self.assertGreater(checked, 10)

    def test_evidence_follows_its_point_when_other_points_are_dropped(self) -> None:
        def evidence(index: int, name: str) -> dict:
            return {"pointIndex": index, "current": {"url": f"https://www.mext.go.jp/{name}.pdf"}}

        diff = {"evidence": [evidence(0, "a"), evidence(1, "x"), evidence(3, "y"), evidence(9, "z")],
                "hasDiff": True, "previousRef": "", "points": ["A", "", 5, "C"]}
        clean, problems = llm_guard.clean_enriched(good(diffFromPrevious=diff), SOURCES)
        self.assertEqual(clean["diffFromPrevious"]["points"], ["A", "C"])
        self.assertEqual(clean["diffFromPrevious"]["evidence"], [evidence(0, "a"), evidence(1, "y")])
        self.assertTrue(problems)
        whole = {**diff, "points": ["A", "B", "C", "D"], "evidence": [evidence(2, "c"), evidence(0, "a")]}
        self.assertEqual(llm_guard.clean_enriched(good(diffFromPrevious=whole), SOURCES), (good(diffFromPrevious=whole), []))
        broken = {**diff, "points": "A"}
        self.assertEqual(llm_guard.clean_enriched(good(diffFromPrevious=broken), SOURCES)[0]["diffFromPrevious"]["evidence"], [])

    def assert_shape(self, d: dict) -> None:
        self.assertIsInstance(d["headline"], str)
        self.assertIn(d["phase"], SOURCES["phases"])
        for key in ("summary", "departments", "themes", "minutesHighlights", "targetInstitutions", "targetAttrs"):
            self.assertIsInstance(d[key], list, key)
            self.assertTrue(all(isinstance(x, str) and x.strip() for x in d[key]), (key, d[key]))
        self.assertTrue(set(d["departments"]) <= set(SOURCES["departments"]))
        for key, fields in (("actionItems", ("dept", "action", "deadline")), ("documentNotes", ("title", "url", "note"))):
            self.assertTrue(all(isinstance(x[f], str) for x in d[key] for f in fields), (key, d[key]))
        diff = d["diffFromPrevious"]
        self.assertIsInstance(diff["hasDiff"], bool)
        self.assertIsInstance(diff["previousRef"], str)
        self.assertTrue(all(isinstance(p, str) for p in diff["points"]))

    def test_broken_values_never_raise_and_never_survive(self) -> None:
        for name, over in BROKEN.items():
            with self.subTest(case=name):
                clean, problems = llm_guard.clean_enriched(good(**over), SOURCES)
                self.assertTrue(problems)
                if clean is not None:
                    self.assert_shape(clean)
        for value in (None, [], "x", 5):
            clean, problems = llm_guard.clean_enriched(value, SOURCES)
            self.assertIsNone(clean)
            self.assertTrue(problems)

    def test_essential_fields_are_required(self) -> None:
        for over in ({"headline": " "}, {"headline": ["a"]}, {"summary": []}, {"phase": "x"}, {"phase": ["a"]}, {"themes": ["x"]}):
            with self.subTest(over=over):
                self.assertIsNone(llm_guard.clean_enriched(good(**over), SOURCES)[0])

    def test_unknown_and_human_only_keys_are_removed_from_model_output(self) -> None:
        forged = good(curated=True, primarySourceVerification={"verified": True, "verifiedBy": "森木"}, id="x", contentHash="y",
                      enrichedAt="z", model="m", backend="b", __proto__={"a": 1})
        forged["actionItems"][0]["verifiedBy"] = "森木"
        clean, _ = llm_guard.clean_enriched(forged, SOURCES)
        self.assertEqual(clean, good())

    def test_problems_do_not_echo_model_text(self) -> None:
        for over in ({"phase": CANARY}, {"themes": [CANARY]}, {"departments": [CANARY]}, {CANARY: 1}):
            _, problems = llm_guard.clean_enriched(good(**over), SOURCES)
            self.assertNotIn("CANARY", json.dumps(problems, ensure_ascii=False))

    def test_saved_files_are_unchanged(self) -> None:
        """保存済みの要約を1件も落とさず、人が付けた印も値も変えない。"""
        files = sorted((ROOT / "data" / "enriched").glob("*.json"))
        self.assertGreater(len(files), 100)
        curated = 0
        held = []
        for path in files:
            data = json.loads(path.read_text(encoding="utf-8"))
            clean, problems = llm_guard.clean_enriched(data, SOURCES, saved=True)
            if problems:
                held.append((path.name, problems))
                continue
            self.assertEqual(clean, data, path.name)
            curated += clean.get("curated") is True
        # 日次更新は要約の後にこのテストを通す。少数の不良は保留で済ませ、公開は止めない。
        self.assertLessEqual(len(held), health_check.MAX_HELD, held)
        self.assertGreater(curated, 0)
        data = good(primarySourceVerification={"verified": True, "verifiedBy": "x"}, curated=True)
        self.assertEqual(llm_guard.clean_enriched(data, SOURCES, saved=True)[0], data)


class SummarizeMainTest(unittest.TestCase):
    def run_main(self, replies: dict[str, object], existing: dict[str, str | bytes] | None = None) -> tuple[dict, dict]:
        """会議IDごとの応答（例外なら送出）で summarize.main を動かす。"""
        meetings = [
            {"id": mid, "councilId": "t", "councilName": "試験部会", "sessionNumber": i, "heading": f"{mid}", "date": f"2026-12-0{i}",
             "agenda": [f"議題{mid}"], "documents": [], "contentHash": f"h{i}", "minutesUrl": None, "materialsUrl": None}
            for i, mid in enumerate(replies, 1)
        ]

        def reply(prompt: str, *_a: object, **_k: object) -> tuple[object, dict]:
            mid = next(m for m in replies if f"@@{m}@@" in prompt)
            value = replies[mid]
            if isinstance(value, Exception):
                raise value
            return value, {"backend": "gemini-api", "model": "stub"}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "enriched").mkdir()
            for mid, body in (existing or {}).items():
                (root / "enriched" / f"{mid}.json").write_bytes(body if isinstance(body, bytes) else body.encode())
            (root / "raw.json").write_text(json.dumps({"meetings": meetings}), encoding="utf-8")
            with (
                mock.patch.object(summarize, "RAW_PATH", root / "raw.json"),
                mock.patch.object(summarize, "ENRICHED_DIR", root / "enriched"),
                mock.patch.object(summarize, "REPORT_PATH", root / "report.json"),
                mock.patch.object(summarize, "missing_required_excerpts_reason", return_value=None),
                mock.patch.object(summarize, "hydrate_meeting_excerpts", side_effect=lambda m, _e: (m, False, False)),
                mock.patch.object(summarize, "build_prompt", side_effect=lambda m, *_: f"@@{m['id']}@@"),
                mock.patch.object(summarize, "call_gemini_api", side_effect=reply),
                mock.patch.object(summarize.time, "sleep"),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--max", "100"]),
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()),
            ):
                summarize.main()
            report = json.loads((root / "report.json").read_text(encoding="utf-8"))
            done = set(report["succeededIds"])
            saved = {p.stem: json.loads(p.read_text(encoding="utf-8")) if p.stem in done else p.read_bytes() for p in (root / "enriched").glob("*")}
        return report, saved

    def test_one_bad_reply_does_not_stop_the_others(self) -> None:
        for err in (TypeError("x"), IndexError("list index out of range"), AttributeError("x"), KeyError("candidates"), RecursionError("x")):
            with self.subTest(err=type(err).__name__):
                report, saved = self.run_main({"a": err, "b": good()})
                self.assertEqual(report["succeededIds"], ["b"])
                self.assertEqual([f["id"] for f in report["failed"]], ["a"])
                self.assertEqual(set(saved), {"b"})
        report, saved = self.run_main({**{k: good(**v) for k, v in BROKEN.items() if k not in ("phase_list",)}, "zz": good()})
        self.assertIn("zz", report["succeededIds"])
        for data in saved.values():
            CleanTest().assert_shape(data)

    def test_unencodable_reply_is_saved_without_the_bad_characters(self) -> None:
        report, saved = self.run_main({"a": good(**BROKEN["surrogate"]), "b": good()})
        self.assertEqual(report["succeededIds"], ["a", "b"])
        self.assertEqual((saved["a"]["headline"], saved["a"]["summary"]), ("見出し", ["要点"]))

    def test_failed_write_keeps_the_previous_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.json"
            llm_guard.write_json(path, {"a": 1})
            before = path.read_bytes()
            self.assertEqual(before, b'{\n  "a": 1\n}\n')
            with self.assertRaises(UnicodeEncodeError):
                llm_guard.write_json(path, {"a": "\ud800"})
            with mock.patch.object(llm_guard.os, "replace", side_effect=OSError("disk")), self.assertRaises(OSError):
                llm_guard.write_json(path, {"a": 2})
            self.assertEqual(path.read_bytes(), before)
            with self.assertRaises(UnicodeEncodeError):
                llm_guard.write_json(Path(tmp) / "new.json", {"a": "\ud800"})
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["a.json"])

    def test_broken_saved_file_does_not_stop_the_next_day(self) -> None:
        """空の要約は作り直し、壊れた要約は人の確認済みかもしれないので触らず、他の会議は続ける。"""
        broken = {"cut": '{"curated": true, "headl', "list": "[]", "deep": "[" * 200_000, "bytes": b"\xff\xfe{"}
        report, saved = self.run_main({"empty": good(), **{k: good() for k in broken}, "ok": good()}, {"empty": "", **broken})
        self.assertEqual(report["succeededIds"], ["empty", "ok"])
        self.assertEqual({f["id"] for f in report["failed"]}, set(broken))
        self.assertEqual({k: saved[k] for k in broken}, {k: v if isinstance(v, bytes) else v.encode() for k, v in broken.items()})
        self.assertEqual(saved["empty"]["headline"], "見出し")

    def test_forged_marks_and_model_text_do_not_reach_files_or_reports(self) -> None:
        forged = good(primarySourceVerification={"verified": True, "verifiedBy": "森木"}, curated=True)
        report, saved = self.run_main({"a": forged, "b": good(phase=CANARY)})
        for key in HUMAN_KEYS:
            self.assertNotIn(key, saved["a"])
        self.assertEqual((saved["a"]["model"], saved["a"]["contentHash"]), ("stub", "h1"))
        self.assertNotIn("CANARY", json.dumps(report, ensure_ascii=False))

    def test_empty_candidates_is_a_value_error(self) -> None:
        for body in ({"candidates": []}, {"promptFeedback": {"blockReason": "OTHER"}}, {"candidates": [{"content": None}]}, [], {"candidates": [{"content": {"parts": ["x"]}}]}):
            resp = io.BytesIO(json.dumps(body).encode())
            with self.subTest(body=body), mock.patch.object(summarize.urllib.request, "urlopen", return_value=resp):
                with self.assertRaises(ValueError):
                    summarize.call_gemini_api("p", "dummy")


class BuildDatasetHoldTest(unittest.TestCase):
    def build(self, meetings: list[object], enriched: dict[str, object]) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "enriched").mkdir()
            (root / "raw.json").write_text(json.dumps({"collectedAt": "2026-12-22T00:00:00+09:00", "meetings": meetings}), encoding="utf-8")
            for mid, value in enriched.items():
                text = value if isinstance(value, str) else json.dumps(value)
                (root / "enriched" / f"{mid}.json").write_text(text, encoding="utf-8")
            none = root / "none.json"
            with (
                mock.patch.object(build_dataset, "RAW_PATH", root / "raw.json"),
                mock.patch.object(build_dataset, "ENRICHED_DIR", root / "enriched"),
                mock.patch.object(build_dataset, "OUT_PATH", root / "out.json"),
                mock.patch.object(build_dataset, "WARP_PATH", none), mock.patch.object(build_dataset, "HISTORICAL_PATH", none),
                mock.patch.object(build_dataset, "CABINET_PATH", none), mock.patch.object(build_dataset, "DIET_PATH", none),
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()),
            ):
                build_dataset.main()
            return json.loads((root / "out.json").read_text(encoding="utf-8"))

    def meeting(self, mid: str, **over: object) -> dict:
        cid = SOURCES["councils"][0]["id"]
        return {"id": mid, "councilId": cid, "councilName": "部会", "councilFullName": "部会", "councilCategory": "中教審", "sessionNumber": 1,
                "heading": "第1回", "date": "2026-12-01", "agenda": ["議題"], "documents": [], "minutesStatus": "pending", "contentHash": "h",
                "materialsUrl": "https://www.mext.go.jp/a.htm", "minutesUrl": None, "noticeUrl": None, "sourceIndexUrl": "https://www.mext.go.jp/", **over}

    def test_undated_and_malformed_meetings_are_held(self) -> None:
        bad = self.meeting("bad")
        del bad["sessionNumber"]
        out = self.build(
            [self.meeting("ok"), self.meeting("undated", date=""), self.meeting("soon", date="", minutesStatus="scheduled"), bad,
             self.meeting("docs", documents=["x"]), self.meeting("num", sessionNumber="x")], {})
        ids = {m["id"] for m in out["meetings"]}
        self.assertTrue({"ok", "soon"} <= ids)
        self.assertFalse(ids & {"undated", "bad", "docs", "num"})
        held = {h["id"]: h["reason"] for h in out["heldMeetings"]}
        self.assertEqual(set(held), {"undated", "bad", "docs", "num"})
        self.assertEqual(held["undated"], "undated")
        self.assertEqual(held["bad"], "malformed")

    def test_nothing_held_leaves_an_empty_list(self) -> None:
        self.assertEqual(self.build([self.meeting("ok")], {})["heldMeetings"], [])

    def test_broken_summary_falls_back_to_the_unsummarized_record(self) -> None:
        cases = {**{k: good(**v) for k, v in BROKEN.items()}, "not_json": "{", "array": []}
        out = self.build([self.meeting(k) for k in cases], cases)
        by_id = {m["id"]: m for m in out["meetings"]}
        self.assertEqual({k for k in by_id if k in cases}, set(cases))
        self.assertFalse(by_id["phase_list"]["hasDetailedSummary"])
        self.assertFalse(by_id["not_json"]["hasDetailedSummary"])
        for mid in cases:
            m = by_id[mid]
            self.assertTrue(all(isinstance(x, str) for x in [*m["summary"], *m["departments"], *m["minutesHighlights"]]), mid)
            self.assertTrue(all(isinstance(a[k], str) for a in m["actionItems"] for k in ("dept", "action", "deadline")), mid)
            self.assertTrue(all(isinstance(p, str) for p in m["diffFromPrevious"]["points"]), mid)
        self.assertEqual({h["id"] for h in out["heldSummaries"]}, set(cases))

    def test_verification_mark_still_shows_when_a_person_saved_it(self) -> None:
        mark = {"verified": True, "verifiedAt": "2026-12-21", "verifiedBy": "x", "scope": "y"}
        out = self.build([self.meeting("ok")], {"ok": good(primarySourceVerification=mark, contentHash="h")})
        m = next(m for m in out["meetings"] if m["id"] == "ok")
        self.assertEqual(m["primarySourceVerification"], mark)


class DocumentNotesTest(unittest.TestCase):
    def test_broken_saved_files_do_not_stop_the_step(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            bodies = {"deep": "[" * 200_000, "empty": "", "cut": "{"}
            for mid, body in bodies.items():
                (Path(tmp) / f"{mid}.json").write_text(body, encoding="utf-8")
            self.assertEqual(document_notes.main(["--enriched-dir", tmp, "--raw-dir", tmp]), 0)
            self.assertEqual({p.stem: p.read_text(encoding="utf-8") for p in Path(tmp).iterdir()}, bodies)


class HealthPolicyTest(unittest.TestCase):
    def test_a_few_holds_warn_and_many_stop(self) -> None:
        for n, level in ((0, None), (1, "warning"), (health_check.MAX_HELD, "warning"), (health_check.MAX_HELD + 1, "error")):
            held = [{"id": f"m{i}", "reason": "undated"} for i in range(n)]
            errors, warnings = health_check.check_held({"heldMeetings": held, "heldSummaries": []})
            self.assertEqual((bool(errors), bool(warnings)), (level == "error", level == "warning"), n)
            if n:
                self.assertIn("m0", (errors + warnings)[0])
        errors, warnings = health_check.check_held({"heldMeetings": [], "heldSummaries": [{"id": "s1", "reason": "x"}]})
        self.assertEqual(errors, [])
        self.assertIn("s1", warnings[0])
        self.assertEqual(health_check.check_held({}), ([], []))

    def test_forbidden_words_from_source_data_only_warn(self) -> None:
        data = {"meetings": [{"id": "m1", "documents": [{"title": "学習コンソール"}]}, {"id": "m2", "headline": "進学率"}]}
        for word, hits, want in (("コンソール", ["dist/a.html"], (0, 1)), ("↗", ["dist/a.html"], (1, 0)), ("↗", [], (0, 0)), ("コンソール", [], (0, 0))):
            with self.subTest(word=word, hits=hits):
                errors, warnings = health_check.judge_forbidden_text(word, hits, data, "dist/")
                self.assertEqual((len(errors), len(warnings)), want)
                if warnings:
                    self.assertIn("m1", warnings[0])

    def test_collect_report_findings_are_warnings(self) -> None:
        report = {"refusedUrls": [{"id": "t-2", "field": "minutesUrl"}], "delistedMeetings": ["t-9"]}
        warnings = health_check.collect_report_warnings(report)
        self.assertEqual(len(warnings), 2)
        self.assertIn("t-2", " ".join(warnings))
        self.assertIn("t-9", " ".join(warnings))
        self.assertEqual(health_check.collect_report_warnings({}), [])


class AuditPromptTest(unittest.TestCase):
    def test_audit_prompt_tells_the_model_to_ignore_instructions_in_sources(self) -> None:
        text = (ROOT / "pipeline" / "audit_quality.py").read_text(encoding="utf-8")
        block = text[text.index("【厳守ルール】"):text.index("【点検対象サンプル】")]
        self.assertRegex(block, r"サンプル.*(指示|命令).*従わ")


if __name__ == "__main__":
    unittest.main()
