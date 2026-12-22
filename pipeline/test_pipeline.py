#!/usr/bin/env python3
"""パイプライン（collect / build_dataset / build_ai_exports / summarize / collect_regulatory）の回帰テスト。"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import build_ai_exports  # noqa: E402
import check_universe  # noqa: E402
import collect  # noqa: E402
import collect_cabinet  # noqa: E402
import collect_diet  # noqa: E402
import collect_regulatory  # noqa: E402
import collect_warp  # noqa: E402
import collect_historical  # noqa: E402
import summarize  # noqa: E402


class HistoricalArchiveTests(unittest.TestCase):
    def test_frozen_archive_matches_dataset_and_primary_links(self) -> None:
        import build_dataset

        records = json.loads(collect_historical.OUT.read_text(encoding="utf-8"))["meetings"]
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "dataset.json"
            with mock.patch.object(build_dataset, "OUT_PATH", out):
                build_dataset.main()
            dataset = json.loads(out.read_text(encoding="utf-8"))
        historical = {m["id"]: m for m in dataset["meetings"] if m["date"] and m["date"] < "2001"}
        self.assertEqual(len(records), 60)
        self.assertEqual({r["id"].split("-")[-1] for r in records}, set(collect_historical.SECTIONS))
        self.assertEqual([r["sessionNumber"] for r in records if r["sessionNumber"]], list(range(1, 30)))
        self.assertEqual(sum(r["councilId"] == "old-chukyo" for r in records), 36)
        self.assertEqual(sum(r["councilId"] == "old-daigaku" for r in records), 13)
        self.assertEqual(sum(r["councilId"] == "old-shokuin" for r in records), 3)
        self.assertEqual(sum(r["councilId"] == "old-gakujutsu" for r in records), 8)
        self.assertEqual(set(historical), {m["id"] for m in records})
        self.assertEqual(dataset["stats"]["minDate"], "1953-07-25")
        self.assertEqual(sum(m["hasDetailedSummary"] for m in historical.values()), 7)
        for raw in records:
            m = historical[raw["id"]]
            self.assertEqual(m["date"], datetime.strptime(raw["date"], "%Y-%m-%d").date().isoformat())
            self.assertEqual(m["sourceArchive"], "ndl-warp")
            self.assertEqual(m["sourceIndexUrl"], collect_historical.INDEX)
            path = next(p for p, cid in collect_historical.COUNCIL_PATHS.items() if cid == m["councilId"])
            self.assertEqual(m["materialsUrl"], collect_historical.BASE + path + "/toushin/" + m["id"].split("-")[-1] + ".htm")
            self.assertEqual([d["url"] for d in m["documents"]], [m["materialsUrl"]])
            key = m["id"].split("-")[-1]
            self.assertEqual(m["agenda"], collect_historical.SECTIONS[key])
            self.assertTrue(m["heading"].strip() and m["headline"].strip())
            self.assertEqual(m["headline"], collect_historical.NOTES.get(key, (m["heading"], []))[0])
            if key == "1309416":
                self.assertEqual(m["heading"], "社会科教育の改善に関する答申")
                self.assertEqual(m["documents"][0]["title"], "社会教育の改善に関する答申")
            else:
                self.assertEqual(m["documents"][0]["title"], m["heading"])
            self.assertTrue(m["agenda"])
            self.assertIn("chi-no-sowa", m["themes"])
            self.assertNotRegex(m["heading"], "要旨|中間|諮問|審議の概要")
            self.assertEqual(m["summary"], raw["summary"])
            self.assertEqual(m["hasDetailedSummary"], bool(m["summary"]))
            self.assertEqual(m["minutesStatus"], "materials_only")
            self.assertNotIn("第0回", build_ai_exports.session_label(m))
        for mid, expected in {
            "old-chukyo-1309479": "1963-01-28", "old-chukyo-1309491": "1969-04-30",
            "old-chukyo-1309492": "1971-06-11", "old-daigaku-1315932": "1998-10-26",
            "old-chukyo-1309737": "1999-12-16", "old-daigaku-1315960": "2000-11-22",
        }.items():
            self.assertEqual(historical[mid]["date"], expected)
            self.assertEqual(len(historical[mid]["summary"]), 2)
        self.assertIn("四六答申", historical["old-chukyo-1309492"]["headline"])
        self.assertIn("quality-assurance", historical["old-daigaku-1315932"]["themes"])
        self.assertIn("graduate-kosen", historical["old-daigaku-1315952"]["themes"])
        self.assertIn("faculty-staff-sd", historical["old-chukyo-1309468"]["themes"])

    def test_teacher_and_academic_reports(self) -> None:
        records = {r["id"]: r for r in json.loads(collect_historical.OUT.read_text(encoding="utf-8"))["meetings"]}
        for mid, expected_date, label in [
            ("old-shokuin-1315369", "1997-07-28", "第1次答申"),
            ("old-shokuin-1315375", "1998-10-29", "第2次答申"),
            ("old-shokuin-1315385", "1999-12-10", "第3次答申"),
            ("old-gakujutsu-1314927", "1997-12-09", "建議"),
            ("old-gakujutsu-1314931", "1997-12-17", "報告"),
            ("old-gakujutsu-1314934", "1998-01-14", "建議"),
            ("old-gakujutsu-1314941", "1998-06-22", "報告"),
            ("old-gakujutsu-1314947", "1998-07-07", "報告"),
            ("old-gakujutsu-1314950", "1999-02-09", "報告"),
            ("old-gakujutsu-1314989", "1999-06-29", "答申"),
            ("old-gakujutsu-1315045", "2000-11-28", "審議のまとめ"),
        ]:
            record = records[mid]
            self.assertEqual(record["date"], expected_date)
            self.assertEqual(record["termLabel"], label)
            self.assertTrue(record["heading"].endswith(f"（{label}）"))
            self.assertEqual(build_ai_exports.session_label(record), label)

    def test_month_only_headers_and_council_paths(self) -> None:
        for key, path, title, stamp, expected in [
            ("1315369", "old_chukyo/old_shokuin_index", "教員養成 （教育職員養成審議会・第1次答申）", "平成9年7月", "1997-07-28"),
            ("1314989", "old_gijyutu/gakujyutu_index", "学術研究 （答申）", "平成11年6月", "1999-06-29"),
        ]:
            href = f"{path}/toushin/{key}.htm"
            links = collect_historical.extract_links(f'<a href="{href}">資料</a>', collect_historical.INDEX)
            url = links[key]
            page = f'<h1>{title}</h1><p class="right">{stamp}<br/>審議会</p>'
            with self.assertRaisesRegex(ValueError, "missing section"):
                collect_historical.parse_record(key, url, url, page)
            record = collect_historical.parse_record(key, url, url, page + " ".join(collect_historical.SECTIONS[key]))
            self.assertEqual(record["date"], expected)
            self.assertEqual(record["sessionNumber"], 0)

    def test_second_report_preserves_link_title_and_corrects_search_heading(self) -> None:
        url = collect_historical.BASE + "old_chukyo/old_chukyo_index/toushin/1309416.htm"
        page = (
            '<h1>社会教育の改善に関する答申 （第2回答申（昭和28年8月8日））</h1>'
            '<p class="right">昭和28年8月8日</p><h2>社会科教育の改善に関する答申</h2>'
            '社会科の改善に関する答申 基本的人権の尊重を中心とする民主的道徳'
        )
        record = collect_historical.parse_record("1309416", url, url, page)
        self.assertEqual(record["documents"][0]["title"], "社会教育の改善に関する答申")
        self.assertEqual(record["heading"], "社会科教育の改善に関する答申")
        self.assertEqual(record["headline"], record["heading"])

    def test_historical_collector_reads_header_not_consultation_date(self) -> None:
        page = ('<a href="/20190611/20190601020547/http://www.mext.go.jp/b_menu/shingi/'
                'old_chukyo/old_chukyo_index/toushin/1309463.htm">短期大学制度の改善についての答申</a>')
        url = collect_historical.extract_links(page, collect_historical.INDEX)["1309463"]
        self.assertTrue(url.startswith(collect_historical.BASE))
        header = ('<h1>短期大学制度の改善についての答申 （第13回答申（昭和31年12月10日））</h1>'
                  '<p class="right">昭和31年12月10日</p><p>（諮問）昭和30年10月17日</p>')
        with self.assertRaises(ValueError):
            collect_historical.parse_record("1309463", url, url, header)
        record = collect_historical.parse_record("1309463", url, url, header + " ".join(collect_historical.SECTIONS["1309463"]))
        self.assertEqual(record["date"], "1956-12-10")
        self.assertEqual(record["termLabel"], "第13回答申")

        # 右上日付が諮問日になっている旧ページ（第9回）は表題の答申日を優先し、外枠表題（第一次答申）も正規化する
        url9 = collect_historical.BASE + "old_chukyo/old_chukyo_index/toushin/1309458.htm"
        page9 = (
            '<h1>私立学校教育の振興についての答申 （第9回答申（昭和30年9月12日））</h1>'
            '<p class="right">昭和30年2月21日 生涯学習政策局政策課</p>'
            + " ".join(collect_historical.SECTIONS["1309458"])
        )
        rec9 = collect_historical.parse_record("1309458", url9, url9, page9)
        self.assertEqual(rec9["date"], "1955-09-12")
        self.assertEqual(rec9["termLabel"], "第9回答申")
        self.assertEqual(
            collect_historical.normalize_heading("文部省 審議会答申等 （21世紀を展望した我が国の教育の在り方について（第一次答申））"),
            "21世紀を展望した我が国の教育の在り方について（第一次答申）",
        )

    def test_collect_skips_frozen_councils(self) -> None:
        sources = json.loads(collect.SOURCES_PATH.read_text(encoding="utf-8"))
        selected = [c for c in sources["councils"] if c["groupId"] == "historical"]
        self.assertEqual({c["id"] for c in selected}, {"old-chukyo", "old-daigaku", "old-shokuin", "old-gakujutsu"})
        self.assertEqual({c["id"] for c in selected}, build_ai_exports.HISTORICAL_COUNCILS)
        self.assertTrue(all(c["category"] == "旧審議会" and c["limit"] == 0 for c in selected))
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            config = root / "sources.json"
            config.write_text(json.dumps({"councils": selected}), encoding="utf-8")
            with (
                mock.patch.object(collect, "SOURCES_PATH", config),
                mock.patch.object(collect, "OUTPUT_PATH", root / "raw.json"),
                mock.patch.object(collect, "EXCERPTS_PATH", root / "excerpts.json"),
                mock.patch.object(collect, "REPORT_PATH", root / "report.json"),
                mock.patch.object(collect, "parse_council_index") as parse,
            ):
                collect.main()
                parse.assert_not_called()


class PipelineRegressionTests(unittest.TestCase):
    def test_content_hash_changes_on_pdf_binary_sha_even_if_excerpt_identical(self) -> None:
        base = {
            "agenda": ["議題A"],
            "documents": [{"url": "https://www.mext.go.jp/example/a.pdf", "title": "資料1", "size": "1MB"}],
            "extractedDocuments": [{"url": "https://www.mext.go.jp/example/a.pdf", "excerpt": "同じ先頭5000文字"}],
            "httpMeta": {"pdfs": {"https://www.mext.go.jp/example/a.pdf": {"etag": "v1", "sha256": "aaa111"}}},
            "minutesUrl": "https://www.mext.go.jp/example/m",
            "minutesExcerpt": "同じ議事録",
        }
        updated = json.loads(json.dumps(base))
        updated["httpMeta"]["pdfs"]["https://www.mext.go.jp/example/a.pdf"]["sha256"] = "bbb222"
        self.assertNotEqual(collect.compute_content_hash(base), collect.compute_content_hash(updated))

    def test_extract_pdf_text_rechecks_on_force_recheck(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            orig_dir = collect.PDF_CACHE_DIR
            collect.PDF_CACHE_DIR = Path(td)
            try:
                url = "https://www.mext.go.jp/example/doc.pdf"
                digest = collect.hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
                cache_file = Path(td) / f"{digest}.txt"
                cache_file.write_text("OLD_EXCERPT", encoding="utf-8")

                # 200 with new PDF bytes updates meta & invalidates cache (外部パッケージ非依存で検証)
                fake_proc = mock.Mock(returncode=0, stdout=b"UPDATED_PDF_TEXT")
                with mock.patch.object(
                    collect,
                    "fetch_bytes_conditional",
                    return_value=(b"%PDF-updated", {"etag": "v2", "lastModified": "", "sha256": "newsha"}, False),
                ):
                    with mock.patch.object(collect.shutil, "which", return_value="/usr/bin/pdftotext"):
                        with mock.patch.object(collect.subprocess, "run", return_value=fake_proc):
                            txt_new, meta = collect.extract_pdf_text(
                                url, pdf_meta={"etag": "v1", "sha256": "oldsha"}, force_recheck=True
                            )
                self.assertEqual(meta["sha256"], "newsha")
                self.assertEqual(txt_new, "UPDATED_PDF_TEXT")

                # 304 preserves existing cache
                cache_file.write_text("NEW_CACHED", encoding="utf-8")
                with mock.patch.object(
                    collect,
                    "fetch_bytes_conditional",
                    return_value=(None, {"etag": "v2", "lastModified": ""}, True),
                ):
                    txt, _ = collect.extract_pdf_text(
                        url, pdf_meta={"etag": "v2", "sha256": "newsha"}, force_recheck=True
                    )
                self.assertEqual(txt, "NEW_CACHED")
            finally:
                collect.PDF_CACHE_DIR = orig_dir

    def test_collect_rechecks_4th_meeting_pdf_on_refresh_even_when_html_304(self) -> None:
        """4件目以降の会議でも --refresh かつ HTML 304 時に PDF 再検証が実行されること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            existing_meetings = []
            entries = []
            for i in range(4, 0, -1):
                url = f"https://www.mext.go.jp/example/doc-{i}.pdf"
                m = {
                    "id": f"c1-{i}",
                    "councilId": "c1",
                    "councilName": "C1",
                    "councilFullName": "Council 1",
                    "councilCategory": "cat",
                    "sessionNumber": i,
                    "termLabel": None,
                    "heading": f"第{i}回",
                    "date": f"2026-0{i}-01",
                    "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                    "materialsUrl": f"https://www.mext.go.jp/example/mat-{i}.html",
                    "minutesUrl": None,
                    "noticeUrl": None,
                    "documents": [{"title": f"資料{i}", "url": url, "size": "1MB"}],
                    "agenda": [f"議題{i}"],
                    "extractedDocuments": [{"title": f"資料{i}", "url": url, "excerpt": f"old-{i}"}],
                    "httpMeta": {"materials": {"etag": f"m{i}"}, "pdfs": {url: {"etag": f"p{i}", "sha256": f"oldsha{i}"}}},
                    "lastCheckedAt": "2026-12-06T00:00:00+09:00",
                }
                existing_meetings.append(m)
                entries.append({k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")})
            raw_path.write_text(json.dumps({"meetings": existing_meetings}), encoding="utf-8")

            pdf_calls: list[str] = []

            def fake_extract_pdf(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                pdf_calls.append(url)
                return "updated-text", {"etag": "v2", "sha256": f"newsha-{url[-5:]}"}

            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", td_path / "source_excerpts.json"),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=entries),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(None, {"etag": "m"}, True)),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_extract_pdf),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py", "--refresh"]),
            ):
                collect.main()

            self.assertEqual(len(pdf_calls), 4, f"All 4 meetings must recheck PDFs on --refresh, got {pdf_calls}")
            written_raw = json.loads(raw_path.read_text(encoding="utf-8"))
            self.assertTrue(all("extractedDocuments" not in m and "minutesExcerpt" not in m for m in written_raw["meetings"]))
            written_exc = json.loads((td_path / "source_excerpts.json").read_text(encoding="utf-8"))
            self.assertEqual(len(written_exc["excerpts"]), 4)

    def test_collect_rechecks_4th_meeting_pdf_on_periodic_recheck_without_refresh(self) -> None:
        """--refresh なしの通常実行でも、4件目の定期再確認期限到来時に force_recheck=True でPDF再検証されること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            existing_meetings = []
            entries = []
            for idx_order, i in enumerate((4, 3, 2, 1)):
                url = f"https://www.mext.go.jp/example/doc-{i}.pdf"
                # 4件目（idx_order == 3）のみ10日前に確認済み＝定期再確認期限(7日)を超過させる
                checked_at = "2026-11-20T00:00:00+09:00" if idx_order == 3 else datetime.now(collect.JST).isoformat(timespec="seconds")
                m = {
                    "id": f"c1-{i}",
                    "councilId": "c1",
                    "councilName": "C1",
                    "councilFullName": "Council 1",
                    "councilCategory": "cat",
                    "sessionNumber": i,
                    "termLabel": None,
                    "heading": f"第{i}回",
                    "date": f"2026-0{i}-01",
                    "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                    "materialsUrl": f"https://www.mext.go.jp/example/mat-{i}.html",
                    "minutesUrl": None,
                    "noticeUrl": None,
                    "documents": [{"title": f"資料{i}", "url": url, "size": "1MB"}],
                    "agenda": [f"議題{i}"],
                    "extractedDocuments": [{"title": f"資料{i}", "url": url, "excerpt": f"old-{i}"}],
                    "httpMeta": {"materials": {"etag": f"m{i}"}, "pdfs": {url: {"etag": f"p{i}", "sha256": f"oldsha{i}"}}},
                    "lastCheckedAt": checked_at,
                }
                existing_meetings.append(m)
                entries.append({k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")})
            raw_path.write_text(json.dumps({"meetings": existing_meetings}), encoding="utf-8")

            pdf_calls: list[tuple[str, bool]] = []

            def fake_extract_pdf(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                pdf_calls.append((url, force_recheck))
                return "updated-text", {"etag": "v2", "sha256": f"newsha-{url[-5:]}"}

            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", td_path / "source_excerpts.json"),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=entries),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(None, {"etag": "m"}, True)),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_extract_pdf),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            self.assertIn(("https://www.mext.go.jp/example/doc-1.pdf", True), pdf_calls, f"4th overdue meeting must recheck PDF with force_recheck=True, got {pdf_calls}")

    def test_summary_stale_takes_precedence_over_past_verification(self) -> None:
        meeting = {
            "hasDetailedSummary": True,
            "summaryStale": True,
            "primarySourceVerification": {
                "verified": True,
                "verifiedBy": "editor",
                "verifiedAt": "2026-11-01",
                "scope": "配付資料1-3",
            },
        }
        label = build_ai_exports.summary_status_label_ja(meeting)
        self.assertIn("要再確認", label)
        self.assertNotIn("一次資料照合済", label)

    def test_stale_summary_is_flagged_in_theme_and_llms_full(self) -> None:
        meeting = {
            "id": "sample-1", "councilName": "部会", "councilFullName": "試験部会",
            "sessionNumber": 1, "hasDetailedSummary": True, "summaryStale": True,
            "summary": ["確認対象の要約"],
        }
        theme = {"slug": "sample", "title": "試験テーマ"}
        dataset = {
            "stats": {"councilCount": 1, "meetingCount": 1, "detailedCount": 1},
            "site": {"title": "試験"}, "themes": [theme], "meetings": [meeting],
        }
        label = build_ai_exports.summary_status_label_ja(meeting)
        self.assertIn("要再確認", label)
        for stale in (True, False):
            meeting["summaryStale"] = stale
            for output in (
                build_ai_exports.render_theme_markdown(theme, [meeting], "https://example.test", "/"),
                build_ai_exports.render_llms_full_txt(dataset, "https://example.test", "/"),
            ):
                self.assertIn("確認対象の要約", output)
                self.assertEqual(output.count(label), int(stale))
                if stale:
                    self.assertLess(output.index(label), output.index("確認対象の要約"))

    def test_regulatory_status_transitions_and_markdown_labels(self) -> None:
        empty_rss = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"></rdf:RDF>'
        with mock.patch.object(collect_regulatory, "fetch_text", return_value=empty_rss):
            items, _ = collect_regulatory.collect_public_comments([
                {
                    "caseId": "111111",
                    "url": "https://public-comment.e-gov.go.jp/servlet/Public?id=111111",
                    "title": "大学設置基準に関する意見募集",
                    "description": "受付締切日時:2026/11/01 23:59",
                    "creator": "",
                    "status": "status_unconfirmed",
                    "deadlineAt": "2026-11-01T23:59:00+09:00",
                }
            ])
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["status"], "closed")

        md = build_ai_exports.render_regulatory_markdown(
            {
                "collectedAt": "2026-12-06T00:00:00+09:00",
                "stats": {"publicCommentCount": 2, "openPublicCommentCount": 0, "resultPublicCommentCount": 0, "lawCount": 0, "totalRevisionsCaptured": 0},
                "publicComments": [
                    {"status": "closed", "publishedAt": "2026-11-01", "title": "大学設置基準案", "url": "https://www.mext.go.jp/example/1"},
                    {"status": "status_unconfirmed", "publishedAt": "2026-11-02", "title": "大学院案", "url": "https://www.mext.go.jp/example/2"},
                ],
                "laws": [],
                "attribution": {},
            },
            "https://aramashi.app",
            "/",
        )
        self.assertIn("募集終了（結果公示前）", md)
        self.assertIn("状態未確認（公式ページ要確認）", md)
        self.assertNotIn("結果公示 / 2026-11-01", md)
        self.assertNotIn("結果公示 / 2026-11-02", md)

    def test_summarize_prev_map_has_no_chronological_reversals(self) -> None:
        raw = json.loads((ROOT / "data" / "raw" / "meetings_raw.json").read_text(encoding="utf-8"))
        # 本番の summarize.build_prev_map を直接呼び出して検証する
        prev_map = summarize.build_prev_map(raw["meetings"])

        reversals = [
            m["id"]
            for m in raw["meetings"]
            if prev_map.get(m["id"]) and m.get("date") and prev_map[m["id"]].get("date") and prev_map[m["id"]]["date"] > m["date"]
        ]
        self.assertEqual(reversals, [])
        self.assertEqual(prev_map["kenkyuhi-7"]["id"], "kenkyuhi-6")

    def test_llms_txt_and_theme_archive_avoid_external_crawl_links(self) -> None:
        sample_dataset = {
            "site": {"title": "あらまし", "subtitle": "高等教育政策ログ"},
            "collectedAt": "2026-12-07T08:00:00+09:00",
            "generatedAt": "2026-12-07T08:05:00+09:00",
            "stats": {
                "councilCount": 1,
                "meetingCount": 2,
                "detailedCount": 1,
                "documentCount": 3,
                "minDate": "2025-01-01",
                "maxDate": "2026-12-01",
            },
            "councilGroups": [{"id": "chukyo", "name": "中教審"}],
            "themes": [
                {
                    "slug": "quality-assurance",
                    "title": "認証評価・質保証",
                    "description": "説明",
                    "departments": ["IR・評価"],
                    "meetingCount": 2,
                    "earliestDate": "2025-01-01",
                    "latestDate": "2026-12-01",
                }
            ],
            "councils": [
                {
                    "id": "shitsu-hosho",
                    "fullName": "質向上・質保証システム部会",
                    "indexUrl": "https://www.mext.go.jp/b_menu/shingi/chukyo/chukyo4/055/index.html",
                    "meetingCount": 2,
                    "latestDate": "2026-12-01",
                }
            ],
            "meetings": [
                {
                    "id": "shitsu-hosho-13",
                    "councilId": "shitsu-hosho",
                    "councilName": "質向上・質保証システム部会",
                    "councilFullName": "大学分科会 質向上・質保証システム部会",
                    "sessionNumber": 13,
                    "date": "2026-12-01",
                    "headline": "最新回",
                    "hasDetailedSummary": True,
                    "minutesStatus": "pending",
                    "materialsUrl": "https://www.mext.go.jp/example/13.html",
                    "documents": [],
                    "summary": ["要点A"],
                },
                {
                    "id": "shitsu-hosho-12",
                    "councilId": "shitsu-hosho",
                    "councilName": "質向上・質保証システム部会",
                    "councilFullName": "大学分科会 質向上・質保証システム部会",
                    "sessionNumber": 12,
                    "date": "2026-10-01",
                    "headline": "過去回",
                    "hasDetailedSummary": False,
                    "minutesStatus": "published",
                    "materialsUrl": "https://www.mext.go.jp/example/12.html",
                    "documents": [],
                },
            ],
        }
        llms_txt = build_ai_exports.render_llms_txt(sample_dataset, "https://aramashi.app", "/")
        self.assertNotIn("mext.go.jp", llms_txt)
        for law_count, label in [(0, "主要法令"), (3, "主要3法令")]:
            text = build_ai_exports.render_llms_txt(sample_dataset, "https://aramashi.app", "/", True, law_count)
            self.assertIn(label, text)
        self.assertIn("https://aramashi.app/api/v1/councils/shitsu-hosho/sessions.json", llms_txt)

        llms_full = build_ai_exports.render_llms_full_txt(sample_dataset, "https://aramashi.app", "/")
        self.assertIn("https://aramashi.app/md/meetings/shitsu-hosho-13.md", llms_full)

        theme_md = build_ai_exports.render_theme_markdown(
            sample_dataset["themes"][0],
            sample_dataset["meetings"],
            "https://aramashi.app",
            "/",
        )
        archive_part = theme_md.split("## 過去回次アーカイブ", 1)[1]
        self.assertIn("https://aramashi.app/md/meetings/shitsu-hosho-12.md", archive_part)
        self.assertNotIn("mext.go.jp", archive_part)

    def test_collect_records_and_preserves_minutes_detected_at(self) -> None:
        """pending -> published 遷移時に minutesDetectedAt を記録し、次回以降も保持する"""
        prev = {
            "id": "c1-1",
            "minutesStatus": "pending",
        }
        now_iso = "2026-12-07T09:00:00+09:00"
        detected = collect.resolve_minutes_detected_at(prev, True, now_iso)
        self.assertEqual(detected, now_iso)

        # 既存 minutesDetectedAt がある場合は上書きしない
        prev2 = {
            "id": "c1-1",
            "minutesStatus": "published",
            "minutesDetectedAt": now_iso,
        }
        preserved = collect.resolve_minutes_detected_at(prev2, True, "2026-12-08T09:00:00+09:00")
        self.assertEqual(preserved, now_iso)

        # 初回から published の過去回次には現在時刻を捏造しない
        self.assertIsNone(collect.resolve_minutes_detected_at(None, True, now_iso))

    def test_collect_cabinet_digital_agency_parser_and_cache_fallback(self) -> None:
        """デジタル庁の日付・議事録判定（_minutes.pdf誤判定防止）と廃止会議のキャッシュ保全を検証"""
        self.assertEqual(
            collect_cabinet.parse_japanese_date("第1回AI・デジタル改革推進会議（令和8年（2026年）10月22日開催）"),
            "2026-10-22",
        )
        self.assertEqual(
            collect_cabinet.parse_japanese_date("令和8年12月7日（月）"),
            "2026-12-07",
        )

        # URLに _minutes.pdf が含まれていてもラベルが「議事次第」なら議事録扱いしない
        s2_html = """
        <main>
          <h2>開催要領</h2><p>令和8年12月7日（月）</p>
          <h2>議事次第</h2>
          <ul><li>1. 開会</li><li>2. 議事：<ul><li>（1）. AI・デジタル改革中間整理（案）について</li><li>（2）. 意見交換</li></ul></li><li>3. 閉会</li></ul>
          <h2>資料</h2>
          <ul>
            <li><a href="/assets/20261207_meeting_ai-digital_minutes.pdf">議事次第（PDF／184KB）</a></li>
            <li><a href="/assets/20261207_meeting_ai-digital_docs_01.pdf">資料1 古川大臣提出資料（PDF／1,904KB）</a></li>
          </ul>
        </main>
        """
        date_iso, agenda, docs, minutes_url, minutes_type = collect_cabinet.parse_digital_agency_session(
            "https://www.digital.go.jp/councils/ai_digital/test", s2_html
        )
        self.assertEqual(date_iso, "2026-12-07")
        self.assertEqual(agenda, ["AI・デジタル改革中間整理(案)について"])
        self.assertIsNone(minutes_url)
        self.assertIsNone(minutes_type)
        self.assertEqual(len(docs), 2)
        self.assertEqual(docs[0]["title"], "議事次第")

        # ラベルが「議事録」のPDFは minutesUrl として抽出される
        s1_html = s2_html.replace(
            "</ul>\n        </main>",
            '<li><a href="/assets/s1_minutes.pdf">議事録（PDF／314KB）</a></li></ul></main>',
        )
        _, _, docs1, m_url1, m_type1 = collect_cabinet.parse_digital_agency_session(
            "https://www.digital.go.jp/councils/ai_digital/test1", s1_html
        )
        self.assertEqual(m_url1, "https://www.digital.go.jp/assets/s1_minutes.pdf")
        self.assertEqual(m_type1, "議事録")
        self.assertEqual(len(docs1), 2)

        # ソフト404等でテーブルが0件になった場合でも既存キャッシュを保全する
        cached = {
            "digital-gyozai-14": {
                "id": "digital-gyozai-14",
                "councilId": "digital-gyozai",
                "date": "2026-07-07",
                "sessionNumber": 14,
            }
        }
        with mock.patch.object(collect_cabinet, "fetch_html", return_value="<html><body>お探しのページが見つかりませんでした</body></html>"):
            preserved = collect_cabinet.collect_cas_table(
                "digital-gyozai",
                "内閣官房 デジタル行財政改革会議",
                "内閣官房 デジタル行財政改革会議",
                "内閣官房・教育DX",
                "https://www.cas.go.jp/jp/seisaku/digital_gyozaikaikaku/index.html",
                cached,
            )
        self.assertEqual(len(preserved), 1)
        self.assertEqual(preserved[0]["id"], "digital-gyozai-14")

    def test_meetings_raw_contains_no_raw_source_excerpts_and_preserves_hashes(self) -> None:
        raw = json.loads((ROOT / "data" / "raw" / "meetings_raw.json").read_text(encoding="utf-8"))
        meetings = raw.get("meetings", [])
        self.assertGreater(len(meetings), 400)
        for m in meetings:
            self.assertNotIn("extractedDocuments", m, f"{m.get('id')} must not store raw extractedDocuments in public repo")
            self.assertNotIn("minutesExcerpt", m, f"{m.get('id')} must not store raw minutesExcerpt in public repo")
            self.assertIsInstance(m.get("sourceTextDigest"), dict, f"{m.get('id')} must keep sourceTextDigest")
            if m.get("contentHash"):
                self.assertEqual(
                    collect.compute_content_hash(m),
                    m["contentHash"],
                    f"contentHash drift detected for {m.get('id')}",
                )

    def test_summarize_attaches_private_excerpts_without_polluting_raw(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            exc_path = Path(td) / "source_excerpts.json"
            exc_path.write_text(
                json.dumps(
                    {
                        "updatedAt": "2026-12-08T04:00:00+09:00",
                        "excerpts": {
                            "m-1": {
                                "extractedDocuments": [{"title": "資料1", "url": "https://www.mext.go.jp/a.pdf", "excerpt": "抽出本文テスト"}],
                                "minutesExcerpt": "議事録抜粋テスト",
                            }
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            meetings = [{"id": "m-1", "date": "2026-12-01", "sourceTextDigest": {"hasExtractedDocuments": True, "hasMinutesExcerpt": True}}]
            attached = summarize.attach_source_excerpts(meetings, exc_path)
            self.assertEqual(attached[0]["extractedDocuments"][0]["excerpt"], "抽出本文テスト")
            self.assertEqual(attached[0]["minutesExcerpt"], "議事録抜粋テスト")
            self.assertNotIn("extractedDocuments", meetings[0])

    def test_crawler_user_agents_and_polite_intervals(self) -> None:
        modules = (collect, check_universe, collect_cabinet, collect_diet, collect_warp, collect_regulatory)
        for mod in modules:
            ua = getattr(mod, "USER_AGENT", "")
            self.assertIn("AramashiBot/", ua, f"{mod.__name__} must identify as AramashiBot")
            self.assertIn("https://aramashi.app/about/", ua, f"{mod.__name__} must include canonical site URL")
            self.assertIn("info@gmoriki.com", ua, f"{mod.__name__} must include contact email")
            self.assertNotIn("daigaku-watch", ua, f"{mod.__name__} must not keep legacy repo URL")
        self.assertGreaterEqual(collect.REQUEST_INTERVAL_SEC, 0.5)
        self.assertGreaterEqual(check_universe.REQUEST_INTERVAL_SEC, 0.5)

    def test_collect_preserves_digest_hash_and_last_checked_on_pdf_fetch_failure(self) -> None:
        """PDFキャッシュなし・定期再確認・HTML 304・PDF取得失敗時に既存ダイジェスト/contentHash/lastCheckedAtが壊れないこと。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            url = "https://www.mext.go.jp/example/doc-1.pdf"
            prev_checked = "2026-11-20T00:00:00+09:00"
            m = {
                "id": "c1-1",
                "councilId": "c1",
                "councilName": "C1",
                "councilFullName": "Council 1",
                "councilCategory": "cat",
                "sessionNumber": 1,
                "termLabel": None,
                "heading": "第1回",
                "date": "2026-06-01",
                "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                "materialsUrl": "https://www.mext.go.jp/example/mat-1.html",
                "minutesUrl": None,
                "noticeUrl": None,
                "documents": [{"title": "資料1", "url": url, "size": "1MB"}],
                "agenda": ["議題1"],
                "httpMeta": {"materials": {"etag": "m1"}, "pdfs": {url: {"etag": "p1", "sha256": "oldsha1"}}},
                "sourceTextDigest": {
                    "extractedDocuments": [{"url": url, "excerptHash": "deadbeef12345678", "pdfSha256": "oldsha1"}],
                    "minutesExcerptHash": collect.hashlib.sha256(b"").hexdigest()[:16],
                    "hasExtractedDocuments": True,
                    "hasMinutesExcerpt": False,
                },
                "lastCheckedAt": prev_checked,
            }
            orig_hash = collect.compute_content_hash(m)
            m["contentHash"] = orig_hash
            raw_path.write_text(json.dumps({"meetings": [m]}), encoding="utf-8")
            entry = {k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")}

            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=[entry]),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(None, {"etag": "m1"}, True)),
                mock.patch.object(collect, "fetch_bytes_conditional", side_effect=OSError("network down")),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            after = json.loads(raw_path.read_text(encoding="utf-8"))["meetings"][0]
            self.assertEqual(after["contentHash"], orig_hash)
            self.assertTrue(after["sourceTextDigest"]["hasExtractedDocuments"])
            self.assertEqual(after["lastCheckedAt"], prev_checked)

    def test_collect_paces_every_consecutive_request_including_index_to_detail_and_errors(self) -> None:
        """一覧→詳細およびエラー後→次リクエストを含む全連続HTTPリクエスト間で待機が発生すること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            index_html = (
                '<h3>第2回（令和8年6月2日）</h3><ul>'
                '<li><a href="mat2.html">配付資料</a></li>'
                '<li><a href="min2.html">議事録</a></li></ul>'
                '<h3>第1回（令和8年6月1日）</h3><ul>'
                '<li><a href="mat1.html">配付資料</a></li></ul>'
            ).encode("utf-8")
            mat_html = b"<h1>Mat</h1><h2>\xe8\xad\xb0\xe9\xa1\x8c</h2><ul><li>\xe8\xad\xb0\xe9\xa1\x8cA</li></ul>"

            events: list[str] = []

            class FakeResp:
                def __init__(self, body: bytes) -> None:
                    self._body = body
                    self.headers = {}

                def read(self, *_size: int) -> bytes:
                    body, self._body = self._body, b""
                    return body

                def __enter__(self) -> "FakeResp":
                    return self

                def __exit__(self, *args) -> None:
                    return None

            def fake_urlopen(req, timeout=25):
                url = req.full_url
                events.append(f"REQ:{url}")
                if url.endswith("/idx"):
                    return FakeResp(index_html)
                if url.endswith("min2.html"):
                    raise OSError("minutes failed")
                return FakeResp(mat_html)

            def fake_sleep(sec: float) -> None:
                events.append(f"SLEEP:{sec:.2f}")

            orig_last = collect._LAST_REQUEST_MONOTONIC
            collect._LAST_REQUEST_MONOTONIC = None
            try:
                with (
                    mock.patch.object(collect, "SOURCES_PATH", sources_path),
                    mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                    mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                    mock.patch.object(collect, "REPORT_PATH", report_path),
                    mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                    mock.patch.object(collect.urllib.request, "urlopen", side_effect=fake_urlopen),
                    mock.patch.object(collect.time, "sleep", side_effect=fake_sleep),
                    mock.patch.object(collect.time, "monotonic", return_value=100.0),
                    mock.patch.object(sys, "argv", ["collect.py", "--no-pdf"]),
                ):
                    collect.main()
            finally:
                collect._LAST_REQUEST_MONOTONIC = orig_last

            req_indices = [i for i, e in enumerate(events) if e.startswith("REQ:")]
            self.assertEqual(len(req_indices), 4, f"Expected 4 requests (idx, mat2, min2-fail, mat1), got {events}")
            # 2回目以降すべてのリクエスト直前に SLEEP が挟まっていること
            for r_idx in req_indices[1:]:
                self.assertTrue(
                    r_idx > 0 and events[r_idx - 1].startswith("SLEEP:"),
                    f"Missing sleep before {events[r_idx]} in {events}",
                )

    def test_summarize_fresh_env_hydrates_4th_meeting_and_blocks_sourceless_save(self) -> None:
        """フレッシュ環境で4件目および比較対象の本文をオンデマンド復元し、取得失敗時はスカスカ要約を保存しないこと。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            enriched_dir = td_path / "enriched"
            enriched_dir.mkdir()
            report_path = td_path / "summarize_report.json"
            sources_path = td_path / "sources.json"
            sources_path.write_text(
                json.dumps(
                    {
                        "themes": [{"slug": "quality-assurance", "title": "質保証"}],
                        "phases": ["論点整理"],
                        "departments": ["教務"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            meetings = []
            for num in (4, 3, 2, 1):
                m = {
                    "id": f"c1-{num}",
                    "councilId": "c1",
                    "councilName": "C1",
                    "councilFullName": "Council 1 Full",
                    "councilCategory": "cat",
                    "sessionNumber": num,
                    "date": f"2026-0{num}-01",
                    "agenda": [f"議題{num}"],
                    "documents": [{"title": f"資料{num}", "url": f"https://www.mext.go.jp/example/doc-{num}.pdf", "size": "1MB"}],
                    "minutesUrl": f"https://www.mext.go.jp/example/min-{num}.html",
                    "minutesStatus": "published",
                    "sourceTextDigest": {
                        "extractedDocuments": [{"url": f"https://www.mext.go.jp/example/doc-{num}.pdf", "excerptHash": f"hash{num}", "pdfSha256": f"sha{num}"}],
                        "minutesExcerptHash": f"minhash{num}",
                        "hasExtractedDocuments": True,
                        "hasMinutesExcerpt": True,
                    },
                    "contentHash": f"chash-{num}",
                }
                meetings.append(m)
            raw_path.write_text(json.dumps({"meetings": meetings}, ensure_ascii=False), encoding="utf-8")

            captured_prompts: dict[str, str] = {}

            def fake_gemini(prompt: str, api_key: str, model: str):
                mid = "c1-2" if "回次: 第2回" in prompt else "c1-1"
                captured_prompts[mid] = prompt
                return (
                    {
                        "headline": "テスト見出し",
                        "summary": ["要点1", "要点2"],
                        "phase": "論点整理",
                        "themes": ["quality-assurance"],
                        "departments": ["教務"],
                        "actionItems": [],
                        "diffFromPrevious": {"hasDiff": True, "previousRef": "第1回", "points": ["変化"]},
                    },
                    {"model": model, "backend": "gemini-api"},
                )

            def fake_extract_pdf(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                return f"PDF本文({url})", {"etag": "e", "sha256": "s"}

            def fake_fetch_html(url: str, etag=None, last_modified=None, timeout=25):
                return f"<div id='contentsMain'>議事録本文({url})</div><!-- /contentsMain -->", {"etag": "e"}, False

            # 1) 4件目(c1-1)と3件目(c1-2, prev=c1-1)がフレッシュ環境でオンデマンド復元され、プロンプトに本文が入ること
            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=fake_gemini),
                mock.patch.object(summarize.time, "sleep", return_value=None),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_extract_pdf),
                mock.patch.object(collect, "fetch_html_conditional", side_effect=fake_fetch_html),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(
                    sys,
                    "argv",
                    ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1", "--meeting-id", "c1-2"],
                ),
            ):
                summarize.main()

            self.assertIn("PDF本文(https://www.mext.go.jp/example/doc-1.pdf)", captured_prompts["c1-1"])
            self.assertIn("議事録本文(https://www.mext.go.jp/example/min-1.html)", captured_prompts["c1-1"])
            self.assertIn("PDF本文(https://www.mext.go.jp/example/doc-1.pdf)", captured_prompts["c1-2"])
            self.assertIn("議事録本文(https://www.mext.go.jp/example/min-1.html)", captured_prompts["c1-2"])
            self.assertTrue((enriched_dir / "c1-1.json").exists())
            self.assertTrue((enriched_dir / "c1-2.json").exists())

            # 2) 本文キャッシュ無し＋オンデマンド取得失敗時は、スカスカ要約を保存せず failed に記録されること
            excerpts_path.unlink()
            (enriched_dir / "c1-1.json").unlink()
            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=AssertionError("LLM must not run when excerpts failed")),
                mock.patch.object(collect, "extract_pdf_text", return_value=("", {"_fetchFailed": True})),
                mock.patch.object(collect, "fetch_html_conditional", side_effect=OSError("down")),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()

            self.assertFalse((enriched_dir / "c1-1.json").exists())
            rep = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(len(rep["failed"]), 1)
            self.assertEqual(rep["failed"][0]["id"], "c1-1")
            self.assertIn("missing_source_excerpts", rep["failed"][0]["reason"])

    def test_summarize_partial_pdf_cache_retries_missing_url_and_blocks_until_complete(self) -> None:
        """PDF A成功・B失敗でAだけキャッシュされた次回実行でもBを再取得し、揃うまで要約を保存しないこと。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            enriched_dir = td_path / "enriched"
            enriched_dir.mkdir()
            report_path = td_path / "summarize_report.json"
            sources_path = td_path / "sources.json"
            sources_path.write_text(
                json.dumps(
                    {
                        "themes": [{"slug": "quality-assurance", "title": "質保証"}],
                        "phases": ["論点整理"],
                        "departments": ["教務"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            url_a = "https://www.mext.go.jp/example/a.pdf"
            url_b = "https://www.mext.go.jp/example/b.pdf"
            m = {
                "id": "c1-1",
                "councilId": "c1",
                "councilName": "C1",
                "councilFullName": "Council 1 Full",
                "councilCategory": "cat",
                "sessionNumber": 1,
                "date": "2026-06-01",
                "agenda": ["議題1"],
                "documents": [
                    {"title": "資料A", "url": url_a, "size": "1MB"},
                    {"title": "資料B", "url": url_b, "size": "1MB"},
                ],
                "minutesUrl": None,
                "minutesStatus": "pending",
                "sourceTextDigest": {
                    "extractedDocuments": [
                        {"url": url_a, "excerptHash": "ha", "pdfSha256": "sa"},
                        {"url": url_b, "excerptHash": "hb", "pdfSha256": "sb"},
                    ],
                    "minutesExcerptHash": collect.hashlib.sha256(b"").hexdigest()[:16],
                    "hasExtractedDocuments": True,
                    "hasMinutesExcerpt": False,
                },
                "contentHash": "chash-ab",
            }
            raw_path.write_text(json.dumps({"meetings": [m]}, ensure_ascii=False), encoding="utf-8")

            # 1回目: A成功・B失敗 -> 保存抑止、Aのみキャッシュ
            run1_calls: list[str] = []

            def fake_pdf_run1(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                run1_calls.append(url)
                if url == url_a:
                    return "本文A", {"etag": "ea", "sha256": "sa"}
                return "", {"_fetchFailed": True}

            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=AssertionError("Must not summarize partial PDFs")),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_pdf_run1),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()

            self.assertEqual(run1_calls, [url_a, url_b])
            self.assertFalse((enriched_dir / "c1-1.json").exists())
            self.assertTrue(excerpts_path.exists())

            # 2回目: Aはキャッシュ済みなのでBだけ再取得。Bが再び失敗なら依然として保存抑止
            run2_calls: list[str] = []

            def fake_pdf_run2(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                run2_calls.append(url)
                return "", {"_fetchFailed": True}

            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=AssertionError("Must not summarize when B still fails")),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_pdf_run2),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()

            self.assertEqual(run2_calls, [url_b])
            self.assertFalse((enriched_dir / "c1-1.json").exists())

            # 3回目: Bが復旧 -> Bのみ取得し、A+B両方がプロンプトに入って保存される
            run3_calls: list[str] = []
            prompts: list[str] = []

            def fake_pdf_run3(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                run3_calls.append(url)
                return "本文B", {"etag": "eb", "sha256": "sb"}

            def fake_gemini_run3(prompt: str, api_key: str, model: str):
                prompts.append(prompt)
                return (
                    {
                        "headline": "完全見出し",
                        "summary": ["要点A", "要点B"],
                        "phase": "論点整理",
                        "themes": ["quality-assurance"],
                        "departments": ["教務"],
                        "actionItems": [],
                        "diffFromPrevious": {"hasDiff": False, "previousRef": "", "points": []},
                    },
                    {"model": model, "backend": "gemini-api"},
                )

            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=fake_gemini_run3),
                mock.patch.object(summarize.time, "sleep", return_value=None),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_pdf_run3),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()

            self.assertEqual(run3_calls, [url_b])
            self.assertEqual(len(prompts), 1)
            self.assertIn("本文A", prompts[0])
            self.assertIn("本文B", prompts[0])
            self.assertTrue((enriched_dir / "c1-1.json").exists())

    def test_summarize_fail_then_collect_reuse_then_summarize_retry_preserves_expected_urls(self) -> None:
        """要約失敗(部分キャッシュAのみ)→collect.main()(4件目can_reuse)→要約再試行で、期待URL[A,B]とcontentHashが縮小せずBが再取得されること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            report_path = td_path / "collect_report.json"
            sum_report_path = td_path / "summarize_report.json"
            enriched_dir = td_path / "enriched"
            enriched_dir.mkdir()
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            sources_path.write_text(
                json.dumps(
                    {
                        "councils": [{"id": "c1", "name": "C1", "fullName": "Council 1 Full", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}],
                        "themes": [{"slug": "quality-assurance", "title": "質保証"}],
                        "phases": ["論点整理"],
                        "departments": ["教務"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            now_recent = datetime.now(collect.JST).isoformat(timespec="seconds")
            url_a = "https://www.mext.go.jp/example/a.pdf"
            url_b = "https://www.mext.go.jp/example/b.pdf"
            existing_meetings = []
            entries = []
            for num in (4, 3, 2, 1):
                docs = (
                    [{"title": "資料A", "url": url_a, "size": "1MB"}, {"title": "資料B", "url": url_b, "size": "1MB"}]
                    if num == 1
                    else [{"title": f"資料{num}", "url": f"https://www.mext.go.jp/example/d{num}.pdf", "size": "1MB"}]
                )
                digest_docs = (
                    [
                        {"url": url_a, "excerptHash": "ha", "pdfSha256": "sa"},
                        {"url": url_b, "excerptHash": "hb", "pdfSha256": "sb"},
                    ]
                    if num == 1
                    else [{"url": f"https://www.mext.go.jp/example/d{num}.pdf", "excerptHash": f"h{num}", "pdfSha256": f"s{num}"}]
                )
                m = {
                    "id": f"c1-{num}",
                    "councilId": "c1",
                    "councilName": "C1",
                    "councilFullName": "Council 1 Full",
                    "councilCategory": "cat",
                    "sessionNumber": num,
                    "termLabel": None,
                    "heading": f"第{num}回",
                    "date": f"2026-0{num}-01",
                    "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                    "materialsUrl": f"https://www.mext.go.jp/example/mat-{num}.html",
                    "minutesUrl": None,
                    "minutesStatus": "pending",
                    "noticeUrl": None,
                    "pageTitle": f"Mat {num}",
                    "documents": docs,
                    "agenda": [f"議題{num}"],
                    "httpMeta": {
                        "materials": {"etag": f"m{num}"},
                        "pdfs": {d["url"]: {"etag": "e", "sha256": d["pdfSha256"]} for d in digest_docs},
                    },
                    "sourceTextDigest": {
                        "extractedDocuments": digest_docs,
                        "minutesExcerptHash": collect.hashlib.sha256(b"").hexdigest()[:16],
                        "hasExtractedDocuments": True,
                        "hasMinutesExcerpt": False,
                    },
                    "lastCheckedAt": now_recent,
                }
                m["contentHash"] = collect.compute_content_hash(m)
                existing_meetings.append(m)
                entries.append({k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")})

            orig_c1_1_hash = existing_meetings[-1]["contentHash"]
            raw_path.write_text(json.dumps({"meetings": existing_meetings}, ensure_ascii=False), encoding="utf-8")

            # Step 1: 要約失敗（4件目 c1-1 の PDF A 成功、B 失敗 -> A のみ非公開キャッシュへ）
            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", sum_report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=AssertionError("Must not summarize partial PDFs")),
                mock.patch.object(
                    collect,
                    "extract_pdf_text",
                    side_effect=lambda url, **kw: ("本文A", {"etag": "ea", "sha256": "sa"}) if url == url_a else ("", {"_fetchFailed": True}),
                ),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()
            self.assertFalse((enriched_dir / "c1-1.json").exists())

            # Step 2: 収集処理 collect.main()（c1-1 は 4件目・URL不変・再確認期限前で can_reuse）
            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=entries),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(None, {"etag": "m"}, True)),
                mock.patch.object(collect, "extract_pdf_text", return_value=("ok", {"etag": "e", "sha256": "s"})),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            after_collect = {m["id"]: m for m in json.loads(raw_path.read_text(encoding="utf-8"))["meetings"]}
            c1_1_after = after_collect["c1-1"]
            self.assertEqual([d["url"] for d in c1_1_after["sourceTextDigest"]["extractedDocuments"]], [url_a, url_b])
            self.assertEqual(c1_1_after["contentHash"], orig_c1_1_hash)

            # Step 3: 要約再試行 -> キャッシュに無い B を確実に再取得し、A+B 揃ってから要約保存
            retry_calls: list[str] = []
            prompts: list[str] = []

            def fake_retry_pdf(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                retry_calls.append(url)
                return "本文B", {"etag": "eb", "sha256": "sb"}

            def fake_retry_gemini(prompt: str, api_key: str, model: str):
                prompts.append(prompt)
                return (
                    {
                        "headline": "再試行完全見出し",
                        "summary": ["要点A", "要点B"],
                        "phase": "論点整理",
                        "themes": ["quality-assurance"],
                        "departments": ["教務"],
                        "actionItems": [],
                        "diffFromPrevious": {"hasDiff": False, "previousRef": "", "points": []},
                    },
                    {"model": model, "backend": "gemini-api"},
                )

            with (
                mock.patch.object(summarize, "RAW_PATH", raw_path),
                mock.patch.object(summarize, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(summarize, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(summarize, "REPORT_PATH", sum_report_path),
                mock.patch.object(summarize, "SOURCES_PATH", sources_path),
                mock.patch.object(summarize, "call_gemini_api", side_effect=fake_retry_gemini),
                mock.patch.object(summarize.time, "sleep", return_value=None),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_retry_pdf),
                mock.patch.dict(summarize.os.environ, {"GEMINI_API_KEY": "dummy"}),
                mock.patch.object(sys, "argv", ["summarize.py", "--backend", "gemini-api", "--meeting-id", "c1-1"]),
            ):
                summarize.main()

            self.assertEqual(retry_calls, [url_b])
            self.assertIn("本文A", prompts[0])
            self.assertIn("本文B", prompts[0])
            self.assertTrue((enriched_dir / "c1-1.json").exists())

    def test_collect_preserves_failed_pdf_in_expected_urls_when_materials_list_changes(self) -> None:
        """資料一覧が[A,B]→[A,B,C]に更新されA・C成功・B失敗（または新規C失敗）でも、失敗URLがsourceTextDigestに残り要約時に再取得されること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            sources_path.write_text(
                json.dumps(
                    {"councils": [{"id": "c1", "name": "C1", "fullName": "Council 1 Full", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            url_a = "https://www.mext.go.jp/example/a.pdf"
            url_b = "https://www.mext.go.jp/example/b.pdf"
            url_c = "https://www.mext.go.jp/example/c.pdf"
            prev_checked = "2026-11-20T00:00:00+09:00"
            m = {
                "id": "c1-1",
                "councilId": "c1",
                "councilName": "C1",
                "councilFullName": "Council 1 Full",
                "councilCategory": "cat",
                "sessionNumber": 1,
                "termLabel": None,
                "heading": "第1回",
                "date": "2026-06-01",
                "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                "materialsUrl": "https://www.mext.go.jp/example/mat-1.html",
                "minutesUrl": None,
                "minutesStatus": "pending",
                "noticeUrl": None,
                "pageTitle": "Mat 1",
                "documents": [
                    {"title": "資料A", "url": url_a, "size": "1MB"},
                    {"title": "資料B", "url": url_b, "size": "1MB"},
                ],
                "agenda": ["議題1"],
                "httpMeta": {
                    "materials": {"etag": "m1"},
                    "pdfs": {
                        url_a: {"etag": "ea", "sha256": "sa"},
                        url_b: {"etag": "eb", "sha256": "sb"},
                    },
                },
                "sourceTextDigest": {
                    "extractedDocuments": [
                        {"url": url_a, "excerptHash": "ha", "pdfSha256": "sa"},
                        {"url": url_b, "excerptHash": "hb", "pdfSha256": "sb"},
                    ],
                    "minutesExcerptHash": collect.hashlib.sha256(b"").hexdigest()[:16],
                    "hasExtractedDocuments": True,
                    "hasMinutesExcerpt": False,
                },
                "lastCheckedAt": prev_checked,
            }
            m["contentHash"] = collect.compute_content_hash(m)
            raw_path.write_text(json.dumps({"meetings": [m]}, ensure_ascii=False), encoding="utf-8")
            # 非公開キャッシュには A のみ存在
            excerpts_path.write_text(
                json.dumps(
                    {"updatedAt": prev_checked, "excerpts": {"c1-1": {"extractedDocuments": [{"title": "資料A", "url": url_a, "excerpt": "本文A"}], "minutesExcerpt": ""}}},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            entry = {k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")}
            updated_mat_html = (
                "<h1>Mat 1</h1><h2>議題</h2><ul><li>議題1</li></ul><h2>配付資料</h2>"
                f'<a href="{url_a}">資料A (PDF:1MB)</a>'
                f'<a href="{url_b}">資料B (PDF:1MB)</a>'
                f'<a href="{url_c}">資料C (PDF:1MB)</a>'
            )

            # ケース1: 資料一覧 [A,B] -> [A,B,C]、A・C 成功、既存 B 失敗
            def fake_pdf_b_fail(url: str, max_chars: int = 8000, pdf_meta=None, force_recheck: bool = False):
                if url == url_a:
                    return "本文A", {"etag": "ea", "sha256": "sa"}
                if url == url_c:
                    return "本文C", {"etag": "ec", "sha256": "sc"}
                return "", {"_fetchFailed": True}

            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=[entry]),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(updated_mat_html, {"etag": "m2"}, False)),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_pdf_b_fail),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            after = json.loads(raw_path.read_text(encoding="utf-8"))["meetings"][0]
            self.assertNotIn("_mergedExtractedDigests", after)
            self.assertEqual([d["url"] for d in after["sourceTextDigest"]["extractedDocuments"]], [url_a, url_b, url_c])
            self.assertEqual(after["sourceTextDigest"]["extractedDocuments"][1]["excerptHash"], "hb")
            self.assertEqual(after["lastCheckedAt"], prev_checked)

            # 続く hydrate で欠損 B を必ず再取得し、失敗中は欠損チェックでブロックされること
            exc_map = summarize.load_excerpts_map(excerpts_path)
            b_retry_calls: list[str] = []
            with mock.patch.object(
                collect,
                "extract_pdf_text",
                side_effect=lambda url, **kw: (b_retry_calls.append(url) or "", {"_fetchFailed": True}),
            ):
                hydrated, _, had_err = summarize.hydrate_meeting_excerpts(after, exc_map)
            self.assertEqual(b_retry_calls, [url_b])
            self.assertIsNotNone(summarize.missing_required_excerpts_reason(hydrated, had_err))

            # ケース2: 新規追加 URL C が通信失敗した場合（キャッシュ無し）も、期待URLに C が残り hydrate が C を再取得すること
            raw_path.write_text(json.dumps({"meetings": [m]}, ensure_ascii=False), encoding="utf-8")
            excerpts_path.unlink()
            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=[entry]),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(updated_mat_html, {"etag": "m3"}, False)),
                mock.patch.object(
                    collect,
                    "extract_pdf_text",
                    side_effect=lambda url, **kw: ("", {"_fetchFailed": True}) if url == url_c else (f"本文({url})", {"etag": "e", "sha256": "s"}),
                ),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            after2 = json.loads(raw_path.read_text(encoding="utf-8"))["meetings"][0]
            self.assertEqual([d["url"] for d in after2["sourceTextDigest"]["extractedDocuments"]], [url_a, url_b, url_c])
            exc_map2 = summarize.load_excerpts_map(excerpts_path)
            c_retry_calls: list[str] = []
            with mock.patch.object(
                collect,
                "extract_pdf_text",
                side_effect=lambda url, **kw: (c_retry_calls.append(url) or "本文C復旧", {"etag": "ec", "sha256": "sc"}),
            ):
                hydrated2, _, had_err2 = summarize.hydrate_meeting_excerpts(after2, exc_map2)
            self.assertEqual(c_retry_calls, [url_c])
            self.assertIsNone(summarize.missing_required_excerpts_reason(hydrated2, had_err2))
            self.assertEqual([d["url"] for d in hydrated2["extractedDocuments"]], [url_a, url_b, url_c])

    def test_collect_preserves_digest_on_http_200_identical_materials_when_pdf_fails(self) -> None:
        """資料ページがHTTP 200で同一の資料一覧を返した状態でPDF取得失敗しても既存ダイジェストとcontentHashを保全すること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            excerpts_path = td_path / "source_excerpts.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://www.mext.go.jp/example/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            url = "https://www.mext.go.jp/example/doc-1.pdf"
            prev_checked = "2026-11-20T00:00:00+09:00"
            m = {
                "id": "c1-1",
                "councilId": "c1",
                "councilName": "C1",
                "councilFullName": "Council 1",
                "councilCategory": "cat",
                "sessionNumber": 1,
                "termLabel": None,
                "heading": "第1回",
                "date": "2026-06-01",
                "sourceIndexUrl": "https://www.mext.go.jp/example/idx",
                "materialsUrl": "https://www.mext.go.jp/example/mat-1.html",
                "minutesUrl": None,
                "noticeUrl": None,
                "pageTitle": "Mat 1",
                "documents": [{"title": "資料1", "url": url, "size": "1MB"}],
                "agenda": ["議題1"],
                "httpMeta": {"materials": {"etag": "m1"}, "pdfs": {url: {"etag": "p1", "sha256": "oldsha1"}}},
                "sourceTextDigest": {
                    "extractedDocuments": [{"url": url, "excerptHash": "deadbeef12345678", "pdfSha256": "oldsha1"}],
                    "minutesExcerptHash": collect.hashlib.sha256(b"").hexdigest()[:16],
                    "hasExtractedDocuments": True,
                    "hasMinutesExcerpt": False,
                },
                "lastCheckedAt": prev_checked,
            }
            orig_hash = collect.compute_content_hash(m)
            m["contentHash"] = orig_hash
            raw_path.write_text(json.dumps({"meetings": [m]}), encoding="utf-8")
            entry = {k: m[k] for k in ("id", "councilId", "councilName", "councilFullName", "councilCategory", "sessionNumber", "termLabel", "heading", "date", "sourceIndexUrl", "materialsUrl", "minutesUrl", "noticeUrl")}
            same_mat_html = (
                '<h1>Mat 1</h1><h2>議題</h2><ul><li>議題1</li></ul>'
                '<h2>配付資料</h2><a href="https://www.mext.go.jp/example/doc-1.pdf">資料1 (PDF:1MB)</a>'
            )

            with (
                mock.patch.object(collect, "SOURCES_PATH", sources_path),
                mock.patch.object(collect, "OUTPUT_PATH", raw_path),
                mock.patch.object(collect, "EXCERPTS_PATH", excerpts_path),
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=[entry]),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(same_mat_html, {"etag": "m2"}, False)),
                mock.patch.object(collect, "fetch_bytes_conditional", side_effect=OSError("pdf down")),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            after = json.loads(raw_path.read_text(encoding="utf-8"))["meetings"][0]
            self.assertEqual(after["contentHash"], orig_hash)
            self.assertTrue(after["sourceTextDigest"]["hasExtractedDocuments"])
            self.assertEqual(after["lastCheckedAt"], prev_checked)

    def test_check_universe_paces_after_slow_response_and_after_final_retry_failure(self) -> None:
        """check_universe.fetch_html が1秒かかる応答完了後および最終リトライ失敗後にも設定間隔を空けること。"""
        clock = {"now": 100.0}
        sleeps: list[float] = []

        def fake_monotonic() -> float:
            return clock["now"]

        def fake_sleep(sec: float) -> None:
            sleeps.append(sec)
            clock["now"] += sec

        class SlowResp:
            headers = {}

            def __init__(self) -> None:
                self._body = b"<html>ok</html>"

            def read(self, *_size: int) -> bytes:
                clock["now"] += 1.0
                body, self._body = self._body, b""
                return body

            def __enter__(self) -> "SlowResp":
                return self

            def __exit__(self, *args) -> None:
                return None

        call_num = {"n": 0}

        def fake_urlopen(req, timeout=20):
            call_num["n"] += 1
            if call_num["n"] == 1:
                return SlowResp()
            if call_num["n"] == 2:
                return SlowResp()
            clock["now"] += 1.0
            raise OSError("fail")

        orig_last = check_universe._LAST_REQUEST_MONOTONIC
        check_universe._LAST_REQUEST_MONOTONIC = None
        try:
            with (
                mock.patch.object(check_universe.urllib.request, "urlopen", side_effect=fake_urlopen),
                mock.patch.object(check_universe.time, "monotonic", side_effect=fake_monotonic),
                mock.patch.object(check_universe.time, "sleep", side_effect=fake_sleep),
            ):
                check_universe.fetch_html("https://www.mext.go.jp/example/1", retries=1)
                sleeps_before_second = len(sleeps)
                check_universe.fetch_html("https://www.mext.go.jp/example/2", retries=1)
                self.assertGreater(len(sleeps), sleeps_before_second)
                self.assertAlmostEqual(sleeps[sleeps_before_second], check_universe.REQUEST_INTERVAL_SEC, places=5)

                with self.assertRaises(OSError):
                    check_universe.fetch_html("https://www.mext.go.jp/example/3", retries=1)
                sleeps_after_fail = len(sleeps)
                with self.assertRaises(OSError):
                    check_universe.fetch_html("https://www.mext.go.jp/example/4", retries=1)
                self.assertGreater(len(sleeps), sleeps_after_fail)
                self.assertAlmostEqual(sleeps[sleeps_after_fail], check_universe.REQUEST_INTERVAL_SEC, places=5)
        finally:
            check_universe._LAST_REQUEST_MONOTONIC = orig_last


class CssHealthCheckTests(unittest.TestCase):
    def test_scan_css_vendor_prefix_order_detects_reversed_declaration(self):
        import health_check

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            bad_css = root / "bad.css"
            bad_css.write_text(
                ".sheet-backdrop { backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }\n",
                encoding="utf-8",
            )
            good_css = root / "good.css"
            good_css.write_text(
                ".sheet-backdrop { -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }\n",
                encoding="utf-8",
            )
            bad_astro = root / "Comp.astro"
            bad_astro.write_text(
                "<div>ok</div><style>.pill { backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }</style>",
                encoding="utf-8",
            )

            hits = health_check.scan_css_vendor_prefix_order([bad_css, good_css, bad_astro], root=root)
            self.assertEqual(len(hits), 2)
            self.assertTrue(any("bad.css" in h for h in hits))
            self.assertTrue(any("Comp.astro" in h for h in hits))

    def test_scan_dist_css_stripped_standard_props(self):
        import health_check

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dist = root / "dist" / "_astro"
            dist.mkdir(parents=True)
            (dist / "bad.css").write_text(
                ".sheet-backdrop{z-index:70;-webkit-backdrop-filter:blur(6px)}",
                encoding="utf-8",
            )
            (dist / "good.css").write_text(
                ".sheet-backdrop{z-index:70;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}",
                encoding="utf-8",
            )

            hits = health_check.scan_dist_css_stripped_standard_props(root / "dist", root=root)
            self.assertEqual(len(hits), 1)
            self.assertIn("bad.css", hits[0])

    def test_paginated_pdf_roundtrip_and_diff_evidence_sanitization(self) -> None:
        # 先頭が画像のみの空ページでも物理ページ番号（p.2, p.3）が1ページずれないこと
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(collect, "PDF_CACHE_DIR", Path(tmp)):
                saved_pages = collect.save_pdf_pages_from_raw(
                    "https://www.mext.go.jp/img_cover.pdf",
                    ["", "actual page two", "actual page three"],
                    pdf_sha256="sha_img_cover_v1",
                )
                self.assertNotIn(1, saved_pages)
                self.assertEqual(saved_pages[2], "actual page two")
                self.assertEqual(saved_pages[3], "actual page three")
                loaded = collect.load_pdf_pages("https://www.mext.go.jp/img_cover.pdf", expected_sha256="sha_img_cover_v1")
                self.assertEqual(loaded[2], "actual page two")
                # SHA不一致時は旧ページキャッシュを採用しない
                self.assertEqual(collect.load_pdf_pages("https://www.mext.go.jp/img_cover.pdf", expected_sha256="sha_different_v2"), {})
                prompt_text = collect.format_excerpt_with_page_markers(
                    collect.normalize_text("\factual page two\factual page three\f"),
                    3500,
                    explicit_pages=loaded,
                )
                self.assertIn("[p.2]\nactual page two", prompt_text)
                self.assertNotIn("[p.1]", prompt_text)

        prev_m = {
            "id": "c1-1",
            "documents": [{"title": "資料1 素案", "url": "https://www.mext.go.jp/prev.pdf"}],
            "sourceTextDigest": {
                "extractedDocuments": [{"url": "https://www.mext.go.jp/prev.pdf", "pdfSha256": "sha_prev_v1"}]
            },
            "extractedDocuments": [
                {
                    "title": "資料1 素案",
                    "url": "https://www.mext.go.jp/prev.pdf",
                    "excerpt": collect.normalize_text("表紙\f前回は検討中と記載\f"),
                    "pages": {1: "表紙", 2: "前回は検討中と記載"},
                },
                {
                    "title": "削除済み旧資料",
                    "url": "https://www.mext.go.jp/removed_old.pdf",
                    "excerpt": "削除済み旧資料の本文",
                    "pages": {1: "削除済み旧資料の本文"},
                },
            ],
        }
        curr_m = {
            "id": "c1-2",
            "documents": [{"title": "資料2 改正案", "url": "https://www.mext.go.jp/curr.pdf"}],
            "sourceTextDigest": {
                "extractedDocuments": [{"url": "https://www.mext.go.jp/curr.pdf", "pdfSha256": "sha_curr_v1"}]
            },
            "extractedDocuments": [
                {
                    "title": "資料2 改正案",
                    "url": "https://www.mext.go.jp/curr.pdf",
                    "excerpt": collect.normalize_text("表紙\f目次\f2028年4月施行予定と明記\f"),
                    "pages": {1: "表紙", 2: "目次", 3: "2028年4月施行予定と明記"},
                }
            ],
        }
        enriched = {
            "diffFromPrevious": {
                "hasDiff": True,
                "previousRef": "第1回",
                "points": ["施行時期が明記された", "根拠不明の項目"],
                "evidence": [
                    {
                        "pointIndex": 0,
                        "previous": {
                            "title": "資料1 素案",
                            "url": "https://www.mext.go.jp/prev.pdf",
                            "pdfPage": 2,
                            "quote": "前回は検討中と記載",
                        },
                        "current": {
                            "title": "資料2 改正案",
                            "url": "https://www.mext.go.jp/curr.pdf",
                            "pdfPage": 3,
                            "quote": "2028年4月施行予定と明記",
                        },
                    },
                    {
                        "pointIndex": 1,
                        "previous": {
                            "title": "捏造URL",
                            "url": "https://evil.example/fake.pdf",
                            "pdfPage": 1,
                            "quote": "捏造引用",
                        },
                        "current": {
                            "title": "資料2 改正案",
                            "url": "https://www.mext.go.jp/curr.pdf",
                            "pdfPage": 2,
                            "quote": "このページには存在しない文言",
                        },
                    },
                ],
            }
        }
        summarize.sanitize_diff_evidence(enriched, curr_m, prev_m)
        diff = enriched["diffFromPrevious"]
        self.assertEqual(diff["previousMeetingId"], "c1-1")
        self.assertEqual(len(diff["evidence"]), 2)
        ev0 = diff["evidence"][0]
        self.assertEqual(ev0["previous"]["pdfPage"], 2)
        self.assertEqual(ev0["current"]["pdfPage"], 3)
        self.assertNotIn("quote", ev0["previous"])
        # pointIndex=1: 捏造URLは除外され、誤ページ番号のpdfPageも除外されてURLのみ残る
        ev1 = diff["evidence"][1]
        self.assertNotIn("previous", ev1)
        self.assertEqual(ev1["current"]["url"], "https://www.mext.go.jp/curr.pdf")
        self.assertNotIn("pdfPage", ev1["current"])

    def test_atom_feed_includes_late_minutes_update(self) -> None:
        dataset = {
            "site": {"title": "あらまし", "subtitle": "高等教育政策ログ"},
            "collectedAt": "2026-12-12T03:00:00+09:00",
            "meetings": [
                {
                    "id": "kenkyuhi-7",
                    "councilId": "kenkyuhi",
                    "councilName": "研究費部会",
                    "sessionNumber": 7,
                    "date": "2026-10-26",
                    "headline": "科研費の今後の在り方",
                    "hasDetailedSummary": False,
                    "minutesStatus": "published",
                    "minutesDetectedAt": "2026-12-10T02:30:00+09:00",
                    "latestUpdate": {
                        "kind": "minutes",
                        "detectedAt": "2026-12-10T02:30:00+09:00",
                        "revision": "minutes:2026-12-10",
                    },
                    "materialsUrl": "https://www.mext.go.jp/example.html",
                    "agenda": ["科研費の在り方について"],
                }
            ],
        }
        xml = build_ai_exports.render_atom_feed(dataset, "https://aramashi.app", "/")
        self.assertIn("【議事録追加】", xml)
        self.assertIn("2026-12-10T02:30:00+09:00", xml)

    def test_page_markers_do_not_change_content_hash(self) -> None:
        import hashlib
        # 実際の pdftotext 旧出力と同じ \f 区切り・5000字超の本文でハッシュ互換性とページ復元を確認
        long_p1 = "表紙と背景説明。" * 400
        long_p2 = "2ページ目の質保証システム改正案の記述。" * 250
        raw_pdftotext = f"{long_p1}\f{long_p2}\f"
        self.assertGreater(len(raw_pdftotext), 5000)

        cleaned = collect.normalize_text(raw_pdftotext)
        excerpt_5000 = cleaned[:5000]
        # 改ページ文字 \f が維持され、物理ページ情報がない旧キャッシュでは誤ページ推定を行わない
        self.assertIn("\f", excerpt_5000)
        self.assertEqual(collect.parse_paginated_pdf_text(excerpt_5000), {})
        explicit = {1: long_p1[:200], 2: long_p2[:200]}
        pages = collect.parse_paginated_pdf_text(excerpt_5000, explicit_pages=explicit)
        self.assertIn(1, pages)
        self.assertIn(2, pages)
        prompt_excerpt = collect.format_excerpt_with_page_markers(excerpt_5000, 3500, explicit_pages=explicit)
        self.assertIn("[p.1]", prompt_excerpt)

        base_entry = {
            "id": "c1-1",
            "date": "2026-12-10",
            "agenda": ["質保証について"],
            "minutesStatus": "pending",
            "documents": [{"title": "資料1", "url": "https://www.mext.go.jp/a.pdf"}],
        }
        e1 = {**base_entry, "extractedDocuments": [{"url": "https://www.mext.go.jp/a.pdf", "excerpt": excerpt_5000}]}
        # 部分失敗経路 (_mergedExtractedDigests) でも完全同一ハッシュになること
        merged_digest = [{"url": "https://www.mext.go.jp/a.pdf", "excerptHash": hashlib.sha256(excerpt_5000.encode("utf-8")).hexdigest()[:16]}]
        e2 = {**base_entry, "_mergedExtractedDigests": merged_digest}
        self.assertEqual(collect.compute_content_hash(e1), collect.compute_content_hash(e2))

    def test_legacy_pdf_without_boundaries_rejects_pdf_page_and_formfeed_parses(self) -> None:
        # 物理ページ情報がない旧キャッシュ本文では（\f の有無に関わらず先頭空ページずれ防止のため）pdfPage=1 を誤採用しない
        self.assertEqual(collect.parse_paginated_pdf_text("1ページ目の文言\n2ページ目の文言"), {})
        self.assertEqual(collect.parse_paginated_pdf_text("1ページ目の文言\f2ページ目の質保証案\f"), {})

        curr_m = {
            "id": "c1-2",
            "documents": [{"title": "資料1", "url": "https://www.mext.go.jp/curr.pdf"}],
            "extractedDocuments": [
                {
                    "title": "資料1",
                    "url": "https://www.mext.go.jp/curr.pdf",
                    "excerpt": "境界なしの旧キャッシュ本文で2ページ目の文言が混在している",
                }
            ],
        }
        enriched = {
            "diffFromPrevious": {
                "hasDiff": True,
                "previousRef": "第1回",
                "points": ["変更点"],
                "evidence": [
                    {
                        "pointIndex": 0,
                        "current": {
                            "title": "資料1",
                            "url": "https://www.mext.go.jp/curr.pdf",
                            "pdfPage": 1,
                            "quote": "2ページ目の文言が混在",
                        },
                    }
                ],
            }
        }
        summarize.sanitize_diff_evidence(enriched, curr_m, None)
        ev = enriched["diffFromPrevious"]["evidence"][0]["current"]
        self.assertEqual(ev["url"], "https://www.mext.go.jp/curr.pdf")
        self.assertNotIn("pdfPage", ev)

    def test_last_checked_at_does_not_overwrite_latest_update(self) -> None:
        import build_dataset
        # 1日目に議事録を検知し、8日目に lastCheckedAt だけ進んでも latestUpdate は minutes のまま維持される
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "meetings_raw.json"
            enriched_dir = root / "enriched"
            enriched_dir.mkdir()
            out_path = root / "dataset.json"
            sources_path = root / "sources.json"
            sources_path.write_text(
                json.dumps(
                    {
                        "site": {"title": "あらまし", "subtitle": "テスト"},
                        "phases": ["論点整理・検討"],
                        "departments": ["教務"],
                        "themes": [{"slug": "quality-assurance", "title": "質保証", "shortTitle": "質保証", "stage": "検討", "description": "", "departments": ["教務"]}],
                        "councilGroups": [{"id": "g1", "parent": "文科省", "name": "G1", "description": "", "officialUrl": "https://example.com", "councilIds": ["c1"]}],
                        "councils": [{"id": "c1", "groupId": "g1", "name": "C1", "fullName": "C1 Full", "category": "部会", "indexUrl": "https://example.com", "defaultThemes": ["quality-assurance"]}],
                    }
                ),
                encoding="utf-8",
            )
            (enriched_dir / "c1-1.json").write_text(
                json.dumps(
                    {
                        "id": "c1-1",
                        "contentHash": "oldhash",
                        "enrichedAt": "2026-12-01T03:00:00+09:00",
                        "curated": True,
                        "headline": "見出し",
                        "summary": ["要点"],
                        "phase": "論点整理・検討",
                        "departments": ["教務"],
                        "themes": ["quality-assurance"],
                        "diffFromPrevious": {"hasDiff": False, "previousRef": "", "points": []},
                        "actionItems": [],
                        "documentNotes": [],
                        "minutesHighlights": [],
                    }
                ),
                encoding="utf-8",
            )
            raw_path.write_text(
                json.dumps(
                    {
                        "collectedAt": "2026-12-18T02:20:00+09:00",
                        "meetings": [
                            {
                                "id": "c1-1",
                                "councilId": "c1",
                                "councilName": "C1",
                                "councilFullName": "C1 Full",
                                "councilCategory": "部会",
                                "sessionNumber": 1,
                                "date": "2026-11-20",
                                "heading": "第1回",
                                "contentHash": "newhash",
                                "contentHashChangedAt": "2026-12-10T02:20:00+09:00",
                                "minutesDetectedAt": "2026-12-10T02:20:00+09:00",
                                "lastCheckedAt": "2026-12-18T02:20:00+09:00",
                                "minutesStatus": "published",
                                "materialsUrl": "https://www.mext.go.jp/example/m",
                                "minutesUrl": "https://www.mext.go.jp/example/g",
                                "agenda": ["議題1"],
                                "documents": [],
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            historical_path = root / "historical.json"
            historical_path.write_text('{"meetings":[]}', encoding="utf-8")
            with (
                mock.patch.object(build_dataset, "HISTORICAL_PATH", historical_path),
                mock.patch.object(build_dataset, "ROOT", root),
                mock.patch.object(build_dataset, "SOURCES_PATH", sources_path),
                mock.patch.object(build_dataset, "RAW_PATH", raw_path),
                mock.patch.object(build_dataset, "ENRICHED_DIR", enriched_dir),
                mock.patch.object(build_dataset, "OUT_PATH", out_path),
                mock.patch.object(build_dataset, "WARP_PATH", root / "none1.json"),
                mock.patch.object(build_dataset, "DIET_PATH", root / "none2.json"),
                mock.patch.object(build_dataset, "CABINET_PATH", root / "none3.json"),
            ):
                build_dataset.main()
            ds = json.loads(out_path.read_text(encoding="utf-8"))
            m = ds["meetings"][0]
            self.assertTrue(m["summaryStale"])
            self.assertEqual(m["latestUpdate"]["kind"], "minutes")
            self.assertEqual(m["latestUpdate"]["revision"], "minutes:2026-12-10")


class NetworkEvidenceTest(unittest.TestCase):
    def test_published_pair_membership(self):
        data = json.loads((ROOT / "src/data/dataset.json").read_text(encoding="utf-8"))
        meetings = {m["id"]: m for m in data["meetings"]}
        network = json.loads((ROOT / "src/data/visuals.json").read_text(encoding="utf-8"))["recentNetwork"]
        labels = network["meetingLabels"]
        used = set()
        for period in ("3m", "6m"):
            window = network["windows"][period]
            for edge in window["edges"]:
                with self.subTest(period=period, pair=(edge["s"], edge["t"])):
                    ids = edge["meetingIds"]
                    self.assertEqual(len(ids), edge["co"])
                    self.assertEqual(len(set(ids)), edge["co"])
                    self.assertEqual(ids[:3], edge["sampleMeetings"])
                    for mid in ids:
                        meeting = meetings[mid]
                        self.assertLessEqual(window["startDate"], meeting["date"])
                        self.assertLessEqual(meeting["date"], window["endDate"])
                        self.assertEqual(labels[mid], [
                            meeting["date"], meeting["councilName"], meeting.get("sessionNumber"), meeting["councilId"], meeting.get("termLabel"),
                        ])
                        used.add(mid)
        self.assertEqual(used, set(labels))


class SourcesSchemaGuardrailTest(unittest.TestCase):
    def test_real_sources_and_enriched_schema_are_consistent(self) -> None:
        import health_check

        sources = json.loads(health_check.SOURCES_PATH.read_text(encoding="utf-8"))
        schema = json.loads(health_check.ENRICHED_SCHEMA_PATH.read_text(encoding="utf-8"))
        self.assertEqual(health_check.check_sources_schema_consistency(sources, schema), [])

    def test_detects_missing_council_group_and_schema_drift(self) -> None:
        import health_check

        sources = {
            "councils": [
                {"id": "c1", "groupId": "g1", "defaultThemes": ["t1"]},
                {"id": "c2", "groupId": "g1", "defaultThemes": ["unknown-theme"]},
                {"id": "h1", "groupId": "historical", "limit": None, "defaultThemes": ["t1"]},
            ],
            "councilGroups": [
                {"id": "g1", "councilIds": ["c1", "dangling"]},
                {"id": "historical", "councilIds": ["h1"]},
            ],
            "themes": [{"slug": "t1"}],
            "departments": ["教務", "学生支援"],
        }
        schema = {
            "properties": {
                "departments": {"items": {"enum": ["教務"]}},
                "themes": {"items": {"enum": ["t1", "t2"]}},
            }
        }
        errs = health_check.check_sources_schema_consistency(sources, schema)
        joined = "\n".join(errs)
        self.assertIn("c2", joined)
        self.assertIn("dangling", joined)
        self.assertIn("limit=0", joined)
        self.assertIn("unknown-theme", joined)
        self.assertIn("departments", joined)
        self.assertIn("themes", joined)


if __name__ == "__main__":
    unittest.main()
