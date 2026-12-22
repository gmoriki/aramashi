#!/usr/bin/env python3
"""収集失敗時の保全、抽出失敗キャッシュ、健全性フィンガープリントの回帰テスト。"""

from __future__ import annotations

import contextlib
import io
import json
import re
import sys
import tempfile
import types
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import collect  # noqa: E402
import collect_cabinet  # noqa: E402
import collect_diet  # noqa: E402
import health_check  # noqa: E402


def quiet():
    return contextlib.redirect_stderr(io.StringIO())


def cabinet_meeting(mid: str, cid: str, date: str, **extra) -> dict:
    return {
        "id": mid, "councilId": cid, "date": date, "sessionNumber": 1, "agenda": ["議題"],
        "documents": [], "sourceArchive": None, "minutesStatus": "pending", **extra,
    }


CABINET_IDS = (
    "csti-plenary", "kyouiku-mirai", "ai-digital-kaikaku", "digital-gyozai", "zaisei-shingi", "kisei-kaikaku",
    "chiiki-daigakuhou", "keizai-shimon", "keizai-shimon-wg7", "csti-yusikisha", "nippon-seicho",
)


class CabinetPreservationTest(unittest.TestCase):
    def run_main(self, cached: list[dict], fetch) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "cabinet.json"
            path.write_text(json.dumps({"meetings": cached}), encoding="utf-8")
            with mock.patch.object(collect_cabinet, "OUT_PATH", path), \
                    mock.patch.object(collect_cabinet, "fetch_html", side_effect=fetch), \
                    mock.patch.object(collect_cabinet.time, "sleep"), \
                    contextlib.redirect_stdout(io.StringIO()), quiet():
                collect_cabinet.main()
            return json.loads(path.read_text(encoding="utf-8"))

    def test_total_outage_keeps_every_council_and_reports_each(self) -> None:
        cached = [cabinet_meeting(f"{c}-old", c, "2026-05-01") for c in CABINET_IDS]

        def down(url, **_kw):
            raise OSError("network down")

        out = self.run_main(cached, down)
        self.assertEqual({m["id"] for m in out["meetings"]}, {m["id"] for m in cached})
        self.assertEqual(out["count"], len(cached))
        self.assertEqual({e["councilId"] for e in out["collectErrors"]}, set(CABINET_IDS))
        self.assertTrue(all(e["error"] and not e.get("auxiliary") for e in out["collectErrors"]))

    def test_one_year_page_failure_keeps_only_missing_sessions(self) -> None:
        year = collect_cabinet.datetime.now(collect_cabinet.JST).year
        row = (
            f"<tr><td>第5回 {year}年3月1日</td><td>大学の機能強化"
            f"<a href='shiryo.html'>資料</a></td></tr>"
        )
        cached = [
            cabinet_meeting(f"keizai-shimon-{year - 1}0401", "keizai-shimon", f"{year - 1}-04-01"),
            cabinet_meeting("keizai-shimon-renamed", "keizai-shimon", f"{year}-03-01"),
        ]

        def fetch(url, **_kw):
            if f"/minutes/{year}/index.html" in url:
                return f"<table>{row}</table>"
            raise OSError("down")

        out = self.run_main(cached, fetch)
        ids = [m["id"] for m in out["meetings"] if m["councilId"] == "keizai-shimon"]
        self.assertIn(f"keizai-shimon-{year}0301", ids)
        self.assertIn(f"keizai-shimon-{year - 1}0401", ids)
        self.assertNotIn("keizai-shimon-renamed", ids, "同じ日の新しい記録がある回を重複して残さない")

    def test_healthy_fetch_does_not_resurrect_withdrawn_sessions(self) -> None:
        year = collect_cabinet.datetime.now(collect_cabinet.JST).year
        row = f"<tr><td>第5回 {year}年3月1日</td><td>大学の機能強化<a href='shiryo.html'>資料</a></td></tr>"
        cached = [cabinet_meeting(f"keizai-shimon-{year}0215", "keizai-shimon", f"{year}-02-15")]

        def fetch(url, **_kw):
            if "/keizai-shimon/kaigi/minutes/" in url and url.endswith("index.html"):
                return f"<table>{row if str(year) in url else ''}</table>"
            raise OSError("down")

        out = self.run_main(cached, fetch)
        ids = [m["id"] for m in out["meetings"] if m["councilId"] == "keizai-shimon"]
        self.assertEqual(ids, [f"keizai-shimon-{year}0301"])
        self.assertNotIn("keizai-shimon", {e["councilId"] for e in out["collectErrors"]})

    def test_empty_parse_with_existing_sessions_is_reported_and_preserved(self) -> None:
        cached = [cabinet_meeting("kisei-kaikaku-20260401", "kisei-kaikaku", "2026-04-01")]

        def fetch(url, **_kw):
            return "<html><body>構造が変わったページ</body></html>"

        out = self.run_main(cached, fetch)
        self.assertIn("kisei-kaikaku-20260401", {m["id"] for m in out["meetings"]})
        self.assertIn("kisei-kaikaku", {e["councilId"] for e in out["collectErrors"]})

    def test_mof_warp_failure_keeps_warp_rows_but_accepts_live_changes(self) -> None:
        live = (
            "<a href='https://warp.ndl.go.jp/1/2/https://www.mof.go.jp/x/proceedings/index.html'>過去</a><table>"
            "<tr><td>令和8年4月1日</td><td>文教・科学技術</td><td>-</td><td>-</td></tr>"
            "<tr><td>令和8年11月20日</td><td>建議</td><td>-</td><td>-</td></tr></table>"
        )
        cached = [
            cabinet_meeting("zaisei-shingi-20190601", "zaisei-shingi", "2019-06-01", sourceArchive="ndl-warp"),
            cabinet_meeting("zaisei-shingi-20260401", "zaisei-shingi", "2026-04-01", sessionNumber=2),
            cabinet_meeting("zaisei-shingi-20260501", "zaisei-shingi", "2026-05-01", sessionNumber=3),
        ]

        def fetch(url, **_kw):
            host = urllib.parse.urlparse(url).netloc
            if host == "www.mof.go.jp":
                return live
            raise OSError("HTTP Error 403: Forbidden")

        out = self.run_main(cached, fetch)
        mof = sorted((m for m in out["meetings"] if m["councilId"] == "zaisei-shingi"), key=lambda m: m["date"])
        self.assertEqual(
            [(m["id"], m["sessionNumber"]) for m in mof],
            [("zaisei-shingi-20190601", 1), ("zaisei-shingi-20260401", 2), ("zaisei-shingi-20261120", 3)],
        )
        err = next(e for e in out["collectErrors"] if e["councilId"] == "zaisei-shingi")
        self.assertTrue(err["auxiliary"])
        self.assertIn("403", err["error"])


class DietPreservationTest(unittest.TestCase):
    def record(self, iid: str, house: str) -> dict:
        return {"id": f"diet-x-{iid}", "issueID": iid, "house": house, "date": "2020-01-01", "councilId": "diet-mext", "agenda": ["既存"]}

    def run_main(self, cached: list[dict], fetch) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "diet.json"
            path.write_text(json.dumps({"meetings": cached}), encoding="utf-8")
            with mock.patch.object(collect_diet, "OUT_PATH", path), \
                    mock.patch.object(collect_diet, "fetch_json", side_effect=fetch), \
                    mock.patch.object(collect_diet.time, "sleep"), \
                    contextlib.redirect_stdout(io.StringIO()), quiet():
                collect_diet.main()
            return json.loads(path.read_text(encoding="utf-8"))

    def api(self, iid: str) -> dict:
        return {"issueID": iid, "date": "2026-11-11", "session": 222, "issue": "第4号", "speechRecord": []}

    def test_one_house_failure_keeps_that_house(self) -> None:
        houses = [c[0] for c in collect_diet.COMMITTEES]
        cached = [self.record(f"old-{i}", h) for i, h in enumerate(houses)]

        def fetch(url):
            house = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["nameOfHouse"][0]
            if house == houses[-1]:
                raise OSError("api down")
            return {"numberOfRecords": 1, "meetingRecord": [self.api("new")]}

        out = self.run_main(cached, fetch)
        ids = {m["issueID"] for m in out["meetings"]}
        self.assertIn("new", ids)
        self.assertIn(f"old-{len(houses) - 1}", ids)
        self.assertNotIn("old-0", ids)
        self.assertEqual(len(out["collectErrors"]), 1)

    def test_truncated_or_empty_result_keeps_existing(self) -> None:
        houses = [c[0] for c in collect_diet.COMMITTEES]
        cached = [self.record(f"old-{i}", h) for i, h in enumerate(houses)]
        for payload in ({"numberOfRecords": 5, "meetingRecord": [self.api("new")]}, {}):
            out = self.run_main(cached, lambda url, p=payload: p)
            ids = {m["issueID"] for m in out["meetings"]}
            self.assertTrue({r["issueID"] for r in cached} <= ids)
            self.assertTrue(out["collectErrors"])

    def test_agenda_lookup_failure_does_not_drop_sessions(self) -> None:
        def fetch(url):
            if "/api/meeting?" in url:
                raise OSError("agenda down")
            return {"numberOfRecords": 1, "meetingRecord": [self.api("new")]}

        out = self.run_main([{**self.record("new", collect_diet.COMMITTEES[0][0])}], fetch)
        self.assertEqual(out["meetings"][0]["agenda"], ["既存"])
        self.assertTrue(out["collectErrors"])


class PdfExtractionCacheTest(unittest.TestCase):
    URL = "https://www.mext.go.jp/a.pdf"

    def extract(self, tmp: str, *, tool_rc: int | None, tool_text: str = "", pypdf=None):
        modules = {"pypdf": pypdf}
        run = mock.Mock(return_value=types.SimpleNamespace(returncode=tool_rc, stdout=tool_text.encode()))
        with mock.patch.object(collect, "PDF_CACHE_DIR", Path(tmp)), \
                mock.patch.object(collect, "fetch_bytes_conditional", return_value=(b"%PDF", {"etag": "e", "sha256": "s" * 64}, False)), \
                mock.patch.object(collect.shutil, "which", return_value=None if tool_rc is None else "/x/pdftotext"), \
                mock.patch.object(collect.subprocess, "run", run), \
                mock.patch.dict(sys.modules, modules), quiet():
            return collect.extract_pdf_text(self.URL, force_recheck=True)

    def test_failed_extraction_is_not_cached_and_is_marked_failed(self) -> None:
        for rc in (None, 1):
            with tempfile.TemporaryDirectory() as tmp:
                text, meta = self.extract(tmp, tool_rc=rc)
                self.assertEqual(text, "")
                self.assertTrue(meta.get("_fetchFailed"))
                self.assertNotIn("etag", meta, "失敗した版の ETag を残すと次回 304 で空のまま固定される")
                self.assertEqual(list(Path(tmp).glob("*.txt")), [])

    def test_image_only_pdf_is_a_successful_empty_result(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            text, meta = self.extract(tmp, tool_rc=0)
            self.assertEqual(text, "")
            self.assertNotIn("_fetchFailed", meta)
            self.assertEqual(len(list(Path(tmp).glob("*.txt"))), 1)

    def test_pypdf_is_used_when_pdftotext_fails(self) -> None:
        page = types.SimpleNamespace(extract_text=lambda: "本文")
        fake = types.SimpleNamespace(PdfReader=lambda _p: types.SimpleNamespace(pages=[page]))
        with tempfile.TemporaryDirectory() as tmp:
            text, meta = self.extract(tmp, tool_rc=1, pypdf=fake)
            self.assertEqual(text, "本文")
            self.assertNotIn("_fetchFailed", meta)


class HealthFingerprintTest(unittest.TestCase):
    def fp(self, errors=(), warnings=(), details=None) -> str:
        return health_check.report_fingerprint(list(errors), list(warnings), details or {})

    def test_only_daily_counters_and_timestamps_are_ignored(self) -> None:
        a = self.fp(warnings=["最終収集日時から 8 日経過しています（2026-12-10T02:00:00+09:00）"])
        b = self.fp(warnings=["最終収集日時から 9 日経過しています（2026-12-10T03:00:00+09:00）"])
        self.assertEqual(a, b)
        self.assertRegex(a, r"^[0-9a-f]{64}$")
        self.assertNotEqual(self.fp(warnings=["要約失敗 1 件"]), self.fp(warnings=["要約失敗 2 件"]))
        self.assertNotEqual(self.fp(errors=["x"]), self.fp(warnings=["x"]))
        self.assertEqual(self.fp(warnings=["a", "b"]), self.fp(warnings=["b", "a"]))

    def test_change_beyond_the_displayed_ids_changes_the_fingerprint(self) -> None:
        ids = [f"m-{i:02d}" for i in range(24)]
        base = self.fp(warnings=["同じ文"], details={"curatedStale": ids})
        self.assertEqual(base, self.fp(warnings=["同じ文"], details={"curatedStale": ids[::-1]}))
        self.assertNotEqual(base, self.fp(warnings=["同じ文"], details={"curatedStale": ids[:-1] + ["m-99"]}))

    def run_health(self, *argv: str, **patches) -> tuple[dict, int]:
        with tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)
            code = 0
            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.object(health_check, "OUT_JSON", t / "h.json"))
                stack.enter_context(mock.patch.object(health_check, "OUT_MD", t / "h.md"))
                for k, v in patches.items():
                    stack.enter_context(mock.patch.object(health_check, k, v))
                stack.enter_context(mock.patch.object(sys, "argv", ["health_check.py", *argv]))
                stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                stack.enter_context(quiet())
                try:
                    health_check.main()
                except SystemExit as exc:
                    code = int(exc.code or 0)
            return json.loads((t / "h.json").read_text(encoding="utf-8")), code

    def test_report_lists_every_curated_id_and_has_fingerprint(self) -> None:
        report, _ = self.run_health()
        stale = report["checks"]["staleSummaries"]
        self.assertEqual(len(stale["curatedIds"]), stale["curatedCount"])
        self.assertRegex(report["fingerprint"], r"^[0-9a-f]{64}$")

    def test_check_dist_without_dist_is_an_error(self) -> None:
        report, code = self.run_health("--check-dist", DIST_DIR=Path("/nonexistent/dist"))
        self.assertEqual(code, 1)
        self.assertTrue(any("dist" in e for e in report["errors"]))

    def test_collect_errors_surface_as_warnings_except_auxiliary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cab, diet = Path(tmp) / "c.json", Path(tmp) / "d.json"
            cab.write_text(json.dumps({"meetings": [], "collectErrors": [
                {"councilId": "kisei-kaikaku", "source": "index", "error": "timeout-x"},
                {"councilId": "zaisei-shingi", "source": "warp", "error": "403-y", "auxiliary": True},
            ]}), encoding="utf-8")
            diet.write_text(json.dumps({"meetings": []}), encoding="utf-8")
            report, _ = self.run_health(CABINET_ARCHIVE_PATH=cab, DIET_ARCHIVE_PATH=diet)
        text = "\n".join(report["warnings"])
        self.assertIn("kisei-kaikaku", text)
        self.assertNotIn("403-y", text)
        self.assertIn("403-y", json.dumps(report["checks"], ensure_ascii=False))


class WorkflowContractTest(unittest.TestCase):
    """YAML ライブラリなしで、日次 workflow の順序と条件だけを確認する。"""

    def setUp(self) -> None:
        self.text = (ROOT / ".github/workflows/daily-update.yml").read_text(encoding="utf-8")

    def test_dependencies_and_cache_are_ready_before_collection(self) -> None:
        collect_at = self.text.index("pipeline/collect.py")
        self.assertLess(self.text.index("pipeline/requirements.txt"), collect_at)
        self.assertLess(self.text.index("actions/cache/restore@"), collect_at)
        self.assertGreater(self.text.index("actions/cache/save@"), self.text.index("pipeline/summarize.py"))
        for block in re.findall(r"actions/cache/(?:restore|save)@.*?(?=\n      - name:)", self.text, re.S):
            self.assertIn("data/raw/pdfs", block)
            self.assertIn("data/raw/source_excerpts.json", block)
            self.assertIn("github.run_id", block)
        req = (ROOT / "pipeline/requirements.txt").read_text(encoding="utf-8")
        self.assertRegex(req, r"(?m)^pypdf==\d")
        self.assertRegex(req, r"(?m)^numpy==\d")

    def test_all_test_suites_run_in_daily_and_deploy(self) -> None:
        deploy = (ROOT / ".github/workflows/deploy.yml").read_text(encoding="utf-8")
        for text in (self.text, deploy):
            for suite in ("test:feedback", "test:mcp", "test:pipeline", "test:workspace"):
                self.assertIn(f"npm run {suite}", text)

    def test_notification_uses_helper_with_failure_state(self) -> None:
        self.assertIn(".github/scripts/notify-health-issue.cjs", self.text)
        self.assertIn("job.status", self.text)


if __name__ == "__main__":
    unittest.main()
