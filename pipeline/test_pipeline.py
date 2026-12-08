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
import collect  # noqa: E402
import collect_cabinet  # noqa: E402
import collect_regulatory  # noqa: E402
import summarize  # noqa: E402


class PipelineRegressionTests(unittest.TestCase):
    def test_content_hash_changes_on_pdf_binary_sha_even_if_excerpt_identical(self) -> None:
        base = {
            "agenda": ["議題A"],
            "documents": [{"url": "https://example.com/a.pdf", "title": "資料1", "size": "1MB"}],
            "extractedDocuments": [{"url": "https://example.com/a.pdf", "excerpt": "同じ先頭5000文字"}],
            "httpMeta": {"pdfs": {"https://example.com/a.pdf": {"etag": "v1", "sha256": "aaa111"}}},
            "minutesUrl": "https://example.com/m",
            "minutesExcerpt": "同じ議事録",
        }
        updated = json.loads(json.dumps(base))
        updated["httpMeta"]["pdfs"]["https://example.com/a.pdf"]["sha256"] = "bbb222"
        self.assertNotEqual(collect.compute_content_hash(base), collect.compute_content_hash(updated))

    def test_extract_pdf_text_rechecks_on_force_recheck(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            orig_dir = collect.PDF_CACHE_DIR
            collect.PDF_CACHE_DIR = Path(td)
            try:
                url = "https://example.com/doc.pdf"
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

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://example.com/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            existing_meetings = []
            entries = []
            for i in range(4, 0, -1):
                url = f"https://example.com/doc-{i}.pdf"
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
                    "sourceIndexUrl": "https://example.com/idx",
                    "materialsUrl": f"https://example.com/mat-{i}.html",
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

    def test_collect_rechecks_4th_meeting_pdf_on_periodic_recheck_without_refresh(self) -> None:
        """--refresh なしの通常実行でも、4件目の定期再確認期限到来時に force_recheck=True でPDF再検証されること。"""
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            sources_path = td_path / "sources.json"
            raw_path = td_path / "meetings_raw.json"
            report_path = td_path / "collect_report.json"
            pdf_dir = td_path / "pdfs"
            pdf_dir.mkdir()

            councils = [{"id": "c1", "name": "C1", "fullName": "Council 1", "category": "cat", "indexUrl": "https://example.com/idx"}]
            sources_path.write_text(json.dumps({"councils": councils}), encoding="utf-8")

            existing_meetings = []
            entries = []
            for idx_order, i in enumerate((4, 3, 2, 1)):
                url = f"https://example.com/doc-{i}.pdf"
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
                    "sourceIndexUrl": "https://example.com/idx",
                    "materialsUrl": f"https://example.com/mat-{i}.html",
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
                mock.patch.object(collect, "REPORT_PATH", report_path),
                mock.patch.object(collect, "PDF_CACHE_DIR", pdf_dir),
                mock.patch.object(collect, "parse_council_index", return_value=entries),
                mock.patch.object(collect, "fetch_html_conditional", return_value=(None, {"etag": "m"}, True)),
                mock.patch.object(collect, "extract_pdf_text", side_effect=fake_extract_pdf),
                mock.patch.object(collect.time, "sleep", return_value=None),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                collect.main()

            self.assertIn(("https://example.com/doc-1.pdf", True), pdf_calls, f"4th overdue meeting must recheck PDF with force_recheck=True, got {pdf_calls}")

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
                    {"status": "closed", "publishedAt": "2026-11-01", "title": "大学設置基準案", "url": "https://example.com/1"},
                    {"status": "status_unconfirmed", "publishedAt": "2026-11-02", "title": "大学院案", "url": "https://example.com/2"},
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


if __name__ == "__main__":
    unittest.main()
