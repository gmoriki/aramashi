#!/usr/bin/env python3
"""documentNotes の URL 補完が、確実に特定できる資料だけに限られることの回帰テスト。"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import audit_quality  # noqa: E402
import document_notes  # noqa: E402

U = "https://www.mext.go.jp/content/{}.pdf".format


def docs(*titles: str) -> list[dict]:
    return [{"title": t, "url": U(i)} for i, t in enumerate(titles)]


class ResolveTest(unittest.TestCase):
    def resolve(self, note: str, *titles: str) -> tuple[str, str]:
        return document_notes.resolve_note_url(note, docs(*titles))

    def assertFound(self, note: str, idx: int, *titles: str) -> None:
        self.assertEqual(self.resolve(note, *titles), (U(idx), ""), note)

    def assertRejected(self, reason: str, note: str, *titles: str) -> None:
        self.assertEqual(self.resolve(note, *titles), ("", reason), note)

    def test_only_notation_differences_are_absorbed(self) -> None:
        self.assertFound("【資料１】ＡＩ の（案）", 1, "議事次第", "【資料1】AIの(案)")
        self.assertFound("資料1-1 改正について", 0, "【資料1-1】改正について", "【資料1-2】諮問について")
        self.assertFound("【資料2】事後評価について", 0, "【資料2】事後評価について\u200b")
        self.assertFound("資料3 とりまとめ（案）", 1, "00_議事次第", "03_とりまとめ(案)")
        self.assertFound("参考資料1 振り返り", 1, "01_振り返り", "参考01_振り返り")
        self.assertFound("資料3 役割の在り方", 0, "【差替】03_役割の在り方")
        self.assertFound("委員名簿", 0, "【参考資料1】委員名簿", "議事次第")
        self.assertFound("議事次第", 0, "議事次第")
        self.assertFound("取組〜現状〜", 0, "取組～現状～")
        # 本文が数字で始まっても、番号と混ざらない
        self.assertFound("資料5 2040年の姿", 0, "【資料5】2040年の姿")
        self.assertRejected("number_conflict", "資料5 2040年の姿", "【資料52】040年の姿", "【資料6】2040年の姿")

    def test_number_disambiguates_equal_bodies(self) -> None:
        self.assertFound("資料2 提出資料", 1, "資料1 提出資料", "資料2 提出資料")

    def test_uncertain_matches_are_rejected(self) -> None:
        self.assertRejected("number_conflict", "資料1 提出資料", "資料2 提出資料")
        self.assertRejected("number_conflict", "資料1 提出資料", "参考資料1 提出資料")
        self.assertRejected("ambiguous", "提出資料", "資料1 提出資料", "資料2 提出資料")
        # 番号の無い候補があっても、同じ本文の別資料が残る限り決めない
        self.assertRejected("ambiguous", "資料1 提出資料", "提出資料", "資料2 提出資料")
        self.assertRejected("no_match", "資料1 改正について", "資料1 改正案の概要")
        self.assertRejected("no_match", "資料1", "資料1 改正案")
        self.assertRejected("no_match", "資料2 方向性について", "資料2 方向性について【一部委員限り】")
        self.assertRejected("no_match", "資料4 概要(東京大学)", "資料4 概要")
        self.assertRejected("no_match", "参考資料1・2 概算要求資料", "参考資料1 概算要求資料", "参考資料2 概算要求資料")
        self.assertRejected("no_match", "【資料3-1〜3-3】関係資料", "【資料3-1】関係資料")
        self.assertRejected("no_documents", "資料1 状況")
        self.assertRejected("no_match", "", "資料1 状況")

    def test_same_url_twice_is_not_ambiguous_and_bad_urls_are_never_used(self) -> None:
        same = [{"title": "名簿", "url": U(1)}, {"title": "名簿", "url": U(1)}]
        self.assertEqual(document_notes.resolve_note_url("名簿", same), (U(1), ""))
        self.assertEqual(document_notes.resolve_note_url("名簿", [{"title": "名簿", "url": "javascript:x"}])[0], "")


class FillTest(unittest.TestCase):
    def test_existing_urls_and_fields_are_untouched(self) -> None:
        data = {"documentNotes": [
            {"title": "資料1 A", "url": "", "note": "n"},
            {"title": "資料2 B", "url": U("foreign"), "note": "n"},
            {"title": "資料9 Z", "url": "", "note": "n"},
        ]}
        report = document_notes.fill_document_note_urls(data, docs("資料1 A", "資料2 B"))
        self.assertEqual([n["url"] for n in data["documentNotes"]], [U(0), U("foreign"), ""])
        self.assertEqual(report["filled"], 1)
        self.assertEqual(report["unresolved"], [{"title": "資料9 Z", "reason": "no_match"}])
        self.assertEqual(report["foreign"], [{"title": "資料2 B", "url": U("foreign")}])

    def test_new_summaries_replace_or_drop_urls_outside_the_source_list(self) -> None:
        data = {"documentNotes": [
            {"title": "資料2 B", "url": U("hallucinated"), "note": "n"},
            {"title": "資料9 Z", "url": U("hallucinated"), "note": "n"},
            {"title": "資料1 A", "url": U(0), "note": "n"},
        ]}
        document_notes.fill_document_note_urls(data, docs("資料1 A", "資料2 B"), drop_foreign=True)
        self.assertEqual([n["url"] for n in data["documentNotes"]], [U(1), "", U(0)])

    def test_malformed_notes_do_not_crash(self) -> None:
        for bad in ({}, {"documentNotes": None}, {"documentNotes": ["x", {"title": None}]}):
            document_notes.fill_document_note_urls(bad, docs("資料1 A"))

    def test_summarize_applies_it_to_generated_output(self) -> None:
        source = (ROOT / "pipeline/summarize.py").read_text(encoding="utf-8")
        self.assertRegex(source, r"fill_document_note_urls\([^)]*drop_foreign=True")


class RepositoryRepairTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.raw = Path(self.tmp.name) / "raw"
        self.enriched = Path(self.tmp.name) / "enriched"
        self.raw.mkdir()
        self.enriched.mkdir()
        m = lambda i: {"id": i, "councilId": i.rsplit("-", 1)[0], "councilName": "会", "sessionNumber": 1, "documents": docs("資料1 A")}  # noqa: E731
        (self.raw / "meetings_raw.json").write_text(json.dumps({"meetings": [m("mext-1")]}), encoding="utf-8")
        for name, mid in (("cabinet", "cab-1"), ("diet", "diet-1"), ("warp", "warp-1"), ("historical", "old-1")):
            (self.raw / f"{name}_archive.json").write_text(json.dumps({"meetings": [m(mid)]}), encoding="utf-8")

    def write(self, mid: str, title: str = "資料1 A", **extra) -> Path:
        path = self.enriched / f"{mid}.json"
        # id を持たない curated ファイルも、ファイル名で特定する
        path.write_text(json.dumps({"headline": "見出し", "documentNotes": [{"title": title, "url": "", "note": "n"}], **extra}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return path

    def test_cli_repairs_all_archives_then_is_idempotent(self) -> None:
        paths = [self.write(i, curated=True, contentHash="h") for i in ("mext-1", "cab-1", "diet-1", "warp-1", "old-1")]
        unresolved = self.write("mext-1x")
        args = ["--enriched-dir", str(self.enriched), "--raw-dir", str(self.raw)]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(document_notes.main([*args, "--check"]), 1)
            self.assertIn('"url": ""', paths[0].read_text(encoding="utf-8"), "--check は書き換えない")
            self.assertEqual(document_notes.main(args), 0)
            for p in paths:
                text = p.read_text(encoding="utf-8")
                self.assertEqual(json.loads(text)["documentNotes"][0]["url"], U(0))
                self.assertEqual(json.loads(text)["contentHash"], "h")
                self.assertTrue(text.endswith("}\n"))
            before = [p.read_bytes() for p in [*paths, unresolved]]
            self.assertEqual(document_notes.main(args), 0)
            self.assertEqual(document_notes.main([*args, "--check"]), 0)
            self.assertEqual(before, [p.read_bytes() for p in [*paths, unresolved]])

    def audit(self) -> list[dict]:
        return audit_quality.inspect_data_quality(
            enriched_dir=self.enriched, raw_meetings_path=self.raw / "meetings_raw.json",
        )

    def test_orphan_audit_knows_every_archive(self) -> None:
        for mid in ("mext-1", "cab-1", "diet-1", "warp-1", "old-1", "really-gone-1"):
            self.write(mid)
        orphan = [f for f in self.audit() if f["fingerprint"].endswith("orphan-enriched-files")]
        self.assertEqual(len(orphan), 1)
        self.assertIn("really-gone-1", orphan[0]["body"])
        self.assertNotIn("cab-1", orphan[0]["body"])

    def test_audit_still_reports_unresolvable_notes_with_reason(self) -> None:
        self.write("mext-1", "資料8 どこにもない")
        found = [f for f in self.audit() if "documentNotes.url" in f["title"]]
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["severity"], "low")
        self.assertIn("no_match", found[0]["body"])
        self.write("mext-1", "資料1 A")
        found = [f for f in self.audit() if "documentNotes.url" in f["title"]]
        self.assertEqual(found[0]["severity"], "high")


if __name__ == "__main__":
    unittest.main()
