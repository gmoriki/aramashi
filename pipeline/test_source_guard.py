"""収集元URL・受信量・日付の検査（source_guard）と、それを使う収集処理の回帰テスト。外部通信はしない。"""

from __future__ import annotations

import gzip
import http.client
import http.server
import threading
import io
import json
import re
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from datetime import date
from email.message import Message
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import check_universe  # noqa: E402
import collect  # noqa: E402
import collect_cabinet  # noqa: E402
import collect_diet  # noqa: E402
import collect_regulatory  # noqa: E402
import collect_warp  # noqa: E402
import source_guard as sg  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
REFUSED = [
    "",
    None,
    5,
    "file:///etc/passwd",
    "ftp://www.mext.go.jp/x",
    "javascript:alert(1)//.go.jp/",
    "data:text/html,x",
    "https://attacker.example/x.pdf",
    "https://go.jp.attacker.example/x",
    "https://www.mext.go.jp.attacker.example/x",
    "https://evilgo.jp/x",
    "https://www.mext.go.jp@attacker.example/",
    "https://user:pw@www.mext.go.jp/",
    "https://www.mext.go.jp:8443/",
    "https://www.mext.go.jp:bad/",
    "http://127.0.0.1/",
    "http://localhost/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "https://www.mext.go.jp\\@attacker.example/",
    "https://www.mext.go.jp/a\nb",
    "//www.mext.go.jp/x",
]


class Resp(io.BytesIO):
    status = 200

    def __init__(self, body: bytes, url: str = "https://www.mext.go.jp/", headers: dict | None = None):
        super().__init__(body)
        self.headers = Message()
        for k, v in (headers or {}).items():
            self.headers[k] = v
        self._url = url

    def geturl(self) -> str:
        return self._url


class OfficialUrlTest(unittest.TestCase):
    def test_refuses_everything_but_https_go_jp(self) -> None:
        for url in REFUSED:
            with self.subTest(url=url):
                self.assertEqual(sg.official_url(url), "")

    def test_accepts_and_normalizes(self) -> None:
        cases = {
            "https://www.mext.go.jp/a?b=1#c": "https://www.mext.go.jp/a?b=1#c",
            "  https://kokkai.ndl.go.jp/api/x ": "https://kokkai.ndl.go.jp/api/x",
            "http://www.mext.go.jp/a.pdf": "https://www.mext.go.jp/a.pdf",
            "http://www.mext.go.jp:80/a.pdf": "https://www.mext.go.jp/a.pdf",
            "https://www.mext.go.jp:443/a.pdf": "https://www.mext.go.jp:443/a.pdf",
            "https://warp.ndl.go.jp/web/20200101/http://www.mext.go.jp/a.htm": "https://warp.ndl.go.jp/web/20200101/http://www.mext.go.jp/a.htm",
            "https://www.mext.go.jp/資料.pdf": "https://www.mext.go.jp/資料.pdf",
            "https://www.mext.go.jp/a\\b.pdf": "https://www.mext.go.jp/a\\b.pdf",  # 古い資料に実在する形
        }
        for url, want in cases.items():
            with self.subTest(url=url):
                self.assertEqual(sg.official_url(url), want)

    def test_every_url_in_current_data_is_unchanged(self) -> None:
        """収集済みデータと設定にある公式URLを1件も落とさず、書き換えもしない。"""
        count = 0
        paths = [ROOT / "pipeline" / "sources.json", *(ROOT / "data" / "raw").glob("*.json")]
        for path in paths:
            def walk(node: object) -> None:
                nonlocal count
                if isinstance(node, dict):
                    for v in node.values():
                        walk(v)
                elif isinstance(node, list):
                    for v in node:
                        walk(v)
                elif isinstance(node, str) and re.match(r"https?://\S+$", node):
                    count += 1
                    if sg.official_url(node) != node:
                        self.fail(f"{path.name}: {node}")
            walk(json.loads(path.read_text(encoding="utf-8")))
        self.assertGreater(count, 10000)

    def test_redirect_outside_official_hosts_is_refused(self) -> None:
        handler = sg.OfficialRedirectHandler()
        req = urllib.request.Request("https://www.mext.go.jp/a", headers={"User-Agent": "t"})
        for bad in ("http://127.0.0.1/", "https://attacker.example/", "file:///etc/passwd"):
            with self.subTest(url=bad), self.assertRaises((ValueError, urllib.error.URLError)):
                handler.redirect_request(req, io.BytesIO(), 302, "Found", Message(), bad)
        ok = handler.redirect_request(req, io.BytesIO(), 302, "Found", Message(), "https://www.mext.go.jp/b")
        self.assertEqual(ok.full_url, "https://www.mext.go.jp/b")
        up = handler.redirect_request(req, io.BytesIO(), 302, "Found", Message(), "http://www.mext.go.jp/b")
        self.assertEqual(up.full_url, "https://www.mext.go.jp/b")

    def test_redirect_guard_is_installed_and_leaves_other_apis_alone(self) -> None:
        opener = urllib.request._opener
        self.assertTrue(any(isinstance(h, sg.OfficialRedirectHandler) for h in opener.handlers))
        req = urllib.request.Request("https://generativelanguage.googleapis.com/x")
        out = sg.OfficialRedirectHandler().redirect_request(req, io.BytesIO(), 302, "Found", Message(), "https://example.com/y")
        self.assertEqual(out.full_url, "https://example.com/y")


class EveryFetcherTest(unittest.TestCase):
    def fetchers(self) -> dict:
        return {
            "collect.fetch_bytes": collect.fetch_bytes,
            "collect.fetch_bytes_conditional": collect.fetch_bytes_conditional,
            "collect.fetch_html_conditional": collect.fetch_html_conditional,
            "collect_cabinet.fetch_html": collect_cabinet.fetch_html,
            "collect_diet.fetch_json": collect_diet.fetch_json,
            "collect_regulatory.fetch_text": collect_regulatory.fetch_text,
            "collect_warp.fetch_bytes": collect_warp.fetch_bytes,
            "collect_warp.fetch_warp_inner": collect_warp.fetch_warp_inner,
            "check_universe.fetch_html": check_universe.fetch_html,
        }

    def test_never_opens_an_unofficial_url(self) -> None:
        for name, fn in self.fetchers().items():
            for bad in ("file:///etc/passwd", "http://127.0.0.1:1/", "https://attacker.example/"):
                with (
                    self.subTest(fn=name, url=bad),
                    mock.patch.object(urllib.request, "urlopen") as opened,
                    mock.patch.object(time, "sleep"),
                ):
                    with self.assertRaises(Exception):
                        fn(bad)
                    opened.assert_not_called()

    def test_oversized_and_compressed_bodies_are_refused(self) -> None:
        bomb = gzip.compress(b"0" * (sg.MAX_HTML_BYTES + 1))
        for name in ("collect_cabinet.fetch_html", "collect_diet.fetch_json", "collect_warp.fetch_bytes", "check_universe.fetch_html"):
            fn = self.fetchers()[name]
            with (
                self.subTest(fn=name),
                mock.patch.object(urllib.request, "urlopen", side_effect=lambda *a, **k: Resp(bomb, headers={"Content-Encoding": "gzip"})),
                mock.patch.object(time, "sleep"),
            ):
                with self.assertRaises(ValueError):
                    fn("https://www.mext.go.jp/x")
        for name in ("collect.fetch_html_conditional", "collect_regulatory.fetch_text"):
            fn = self.fetchers()[name]
            with (
                self.subTest(fn=name),
                mock.patch.object(urllib.request, "urlopen", side_effect=lambda *a, **k: Resp(b"0" * (sg.MAX_HTML_BYTES + 1))),
                mock.patch.object(time, "sleep"),
            ):
                with self.assertRaises(ValueError):
                    fn("https://www.mext.go.jp/x")


class LimitsTest(unittest.TestCase):
    def test_read_limited(self) -> None:
        self.assertEqual(sg.read_limited(Resp(b"abc"), 3), b"abc")
        with self.assertRaises(ValueError):
            sg.read_limited(Resp(b"abcd"), 3)

    def test_read_limited_stops_a_slow_stream(self) -> None:
        class Slow:
            def read(self, _n: int = -1) -> bytes:
                return b"x"

        ticks = iter(range(0, 100000, 10))
        with mock.patch.object(sg.time, "monotonic", side_effect=lambda: next(ticks)):
            with self.assertRaises(TimeoutError):
                sg.read_limited(Slow(), 10**9, max_seconds=60)

    def test_real_http_response(self) -> None:
        """実際の HTTP 応答で、途中切断を例外にし、少しずつ届く応答を時間で打ち切る。"""
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args) -> None:
                pass

            def do_GET(self) -> None:
                self.send_response(200)
                if self.path in ("/cut", "/full"):
                    self.send_header("Content-Length", "1000")
                self.end_headers()
                try:
                    if self.path == "/slow":
                        for _ in range(60):
                            self.wfile.write(b"a")
                            self.wfile.flush()
                            time.sleep(0.1)
                    else:
                        self.wfile.write(b"a" * (300 if self.path == "/cut" else 1000))
                except OSError:
                    pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def get(path: str, **kwargs) -> bytes:
            with opener.open(f"http://127.0.0.1:{server.server_port}{path}", timeout=5) as resp:
                return sg.read_limited(resp, 10_000, **kwargs)

        self.assertEqual(len(get("/full")), 1000)
        self.assertEqual(len(get("/close")), 1000)
        with self.assertRaises(http.client.IncompleteRead):
            get("/cut")
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            get("/slow", max_seconds=1)
        self.assertLess(time.monotonic() - started, 3)

    def test_gunzip_limited(self) -> None:
        self.assertEqual(sg.gunzip_limited(gzip.compress(b"abc"), 3), b"abc")
        with self.assertRaises(ValueError):
            sg.gunzip_limited(gzip.compress(b"0" * 5_000_000), 1000)

    def test_time_limit_interrupts_a_runaway_regex_and_restores_the_timer(self) -> None:
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            with sg.time_limit(1):
                re.search(r"(a+)+$", "a" * 60 + "b")
        self.assertLess(time.monotonic() - started, 5)
        with sg.time_limit(1):
            pass
        time.sleep(1.1)  # 解除されていなければ、ここで割り込まれる

    def test_dates(self) -> None:
        today = date(2026, 12, 22)
        self.assertEqual(sg.valid_iso_date(2026, 12, 21, today=today), "2026-12-21")
        self.assertEqual(sg.valid_iso_date(2027, 3, 1, today=today), "2027-03-01")
        self.assertEqual(sg.valid_iso_date(1953, 7, 1, today=today), "1953-07-01")
        for bad in ((2026, 13, 45), (2026, 2, 30), (2098, 1, 1), (0, 1, 1), (10**9, 1, 1)):
            with self.subTest(bad=bad):
                self.assertIsNone(sg.valid_iso_date(*bad, today=today))
        for mod in (collect, collect_cabinet, collect_warp):
            with self.subTest(mod=mod.__name__):
                self.assertIsNone(mod.parse_japanese_date("令和8年13月45日"))
                self.assertIsNone(mod.parse_japanese_date("令和80年1月1日"))
                self.assertEqual(mod.parse_japanese_date("令和8年12月1日"), "2026-12-01")
                self.assertEqual(mod.parse_japanese_date("平成元年2月3日"), "1989-02-03")

    def test_session_number_is_bounded(self) -> None:
        for mod in (collect, collect_warp):
            with self.subTest(mod=mod.__name__):
                self.assertEqual(mod.parse_session_number("第13期 第143回"), 143)
                self.assertIsNone(mod.parse_session_number("第" + "9" * 300 + "回"))


OLD_INDEX_PATTERN = re.compile(r"<h3[^>]*>(.*?)</h3>\s*<ul[^>]*>(.*?)</ul>", re.S | re.I)


class IndexScanTest(unittest.TestCase):
    def test_same_result_as_the_previous_pattern(self) -> None:
        for html in (
            "",
            "<h3>a</h3><ul><li>1</li></ul>",
            "<H3 class='x'>a</H3>\n <UL id=1>1</UL><h3>b</h3>\n<ul>2</ul>",
            "<h3>見出しだけ</h3><p>x</p><h3>b</h3><ul>2</ul><h3>c</h3>",
            "<h3>a</h3><ul>1<ul>2</ul>3</ul><h3>b</h3><ul>4</ul>",
            "<h3>a</h3><ul>閉じない<h3>b</h3>",
            "<h3>a<h3>b</h3><ul>1</ul>",
            "<h3>a</h3><p></p><ul>1</ul>",
        ):
            with self.subTest(html=html):
                self.assertEqual(list(collect.iter_index_sections(html)), OLD_INDEX_PATTERN.findall(html))

    def test_pathological_page_is_fast(self) -> None:
        for html in ("<h3></h3><ul>" * 20000, "<h3" * 100000, "<h3>" * 50000, "<h3></h3>" * 50000):
            started = time.monotonic()
            list(collect.iter_index_sections(html))
            self.assertLess(time.monotonic() - started, 2)


INDEX = "https://www.mext.go.jp/t/index.htm"


class CollectMainTest(unittest.TestCase):
    def run_main(self, index_html: str, pages: dict[str, str], previous: list[dict] | None = None, etag: str = "", excerpts: dict | None = None, **council_extra: object) -> tuple[list[dict], dict, list[str]]:
        council = {"id": "t", "name": "試験部会", "fullName": "試験部会", "category": "中教審", "indexUrl": INDEX, **council_extra}
        opened: list[str] = []
        site = {INDEX: index_html, **pages}

        def urlopen(req, timeout=None):  # noqa: ANN001
            url = req.full_url if hasattr(req, "full_url") else req
            opened.append(url)
            if url not in site:
                raise urllib.error.URLError("not found")
            return Resp(site[url].encode(), url, {"ETag": etag} if etag else None)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "sources.json").write_text(json.dumps({"councils": [council]}), encoding="utf-8")
            if previous is not None:
                (root / "raw.json").write_text(json.dumps({"meetings": previous}), encoding="utf-8")
            if excerpts is not None:
                (root / "excerpts.json").write_text(json.dumps({"excerpts": excerpts}), encoding="utf-8")
            with (
                mock.patch.object(collect, "SOURCES_PATH", root / "sources.json"),
                mock.patch.object(collect, "OUTPUT_PATH", root / "raw.json"),
                mock.patch.object(collect, "EXCERPTS_PATH", root / "excerpts.json"),
                mock.patch.object(collect, "REPORT_PATH", root / "report.json"),
                mock.patch.object(collect, "PDF_CACHE_DIR", root / "pdfs"),
                mock.patch.object(urllib.request, "urlopen", side_effect=urlopen),
                mock.patch.object(collect.time, "sleep"),
                mock.patch.object(sys, "argv", ["collect.py"]),
            ):
                (root / "pdfs").mkdir()
                collect.main()
            raw = json.loads((root / "raw.json").read_text(encoding="utf-8"))["meetings"]
            report = json.loads((root / "report.json").read_text(encoding="utf-8"))
            self.excerpts = json.loads((root / "excerpts.json").read_text(encoding="utf-8"))["excerpts"]
        return raw, report, opened

    def test_bad_links_are_dropped_without_losing_the_meeting(self) -> None:
        index = (
            '<h3>令和8年12月2日 第2回</h3><ul><li><a href="/t/m2.htm">配付資料</a></li><li><a href="file:///etc/passwd">議事録</a></li></ul>'
            '<h3>令和8年12月1日 第1回</h3><ul><li><a href="/t/m1.htm">配付資料</a></li></ul>'
        )
        page = (
            '<h1>第2回</h1><h2>資料</h2><a href="javascript:alert(1)//x.pdf">資料1</a>'
            '<a href="http://attacker.example/x.pdf">資料2</a><a href="/t/ok.pdf">資料3</a>'
        )
        raw, report, opened = self.run_main(index, {"https://www.mext.go.jp/t/m2.htm": page, "https://www.mext.go.jp/t/m1.htm": page})
        by_id = {m["id"]: m for m in raw}
        self.assertEqual(set(by_id), {"t-1", "t-2"})
        self.assertFalse(by_id["t-2"]["minutesUrl"])
        self.assertEqual(by_id["t-2"]["minutesStatus"], "pending")
        self.assertEqual([d["url"] for d in by_id["t-2"]["documents"]], ["https://www.mext.go.jp/t/ok.pdf"])
        self.assertTrue(all(u.startswith("https://www.mext.go.jp/") for u in opened), opened)
        refused = report["refusedUrls"]
        self.assertTrue({"id": "t-2", "field": "minutesUrl"} in refused, refused)
        self.assertTrue({"id": "t-2", "field": "documents"} in refused, refused)
        self.assertNotIn("attacker", json.dumps(report))

    def test_known_meeting_keeps_its_record_when_its_link_turns_bad(self) -> None:
        """収集済みの会議のリンクが不正な形に変わっても、前回の議題・資料・抜粋・公開状態を失わない。"""
        base = "https://www.mext.go.jp/t/"
        good_index = '<h3>令和8年12月2日 第2回</h3><ul><li><a href="/t/m2.htm">配付資料</a></li><li><a href="/t/g2.htm">議事録</a></li></ul>'
        pages = {base + "m2.htm": '<h1>第2回</h1><h2>議題</h2><ul><li>大学の議題</li></ul><h2>資料</h2>', base + "g2.htm": "<p>議事録の本文</p>", base + "m1.htm": "<h1>第1回</h1>"}
        first, _, _ = self.run_main(good_index, pages)
        excerpts = self.excerpts
        self.assertEqual((first[0]["agenda"], first[0]["minutesStatus"]), (["大学の議題"], "published"))
        self.assertIn("議事録の本文", excerpts["t-2"]["minutesExcerpt"])
        other = '<h3>令和8年12月1日 第1回</h3><ul><li><a href="/t/m1.htm">配付資料</a></li></ul>'
        for bad in ("http://[x/m", "https://attacker.example/m", "javascript:alert(1)"):
            for old in ("/t/m2.htm", "/t/g2.htm"):
                with self.subTest(bad=bad, old=old):
                    raw, report, _ = self.run_main(good_index.replace(old, bad) + other, pages, first, excerpts=excerpts)
                    by_id = {m["id"]: m for m in raw}
                    self.assertEqual(set(by_id), {"t-1", "t-2"})
                    self.assertEqual(by_id["t-2"], first[0])
                    self.assertEqual(self.excerpts["t-2"], excerpts["t-2"])
                    self.assertEqual([x["id"] for x in report["refusedUrls"]], ["t-2"])
                    self.assertEqual(report["delistedMeetings"], [])
        # 前回は無かったリンクが不正なだけなら、そのリンクだけを落として更新を続ける
        pending, _, _ = self.run_main(good_index.replace('<li><a href="/t/g2.htm">議事録</a></li>', ""), pages)
        pages[base + "m2.htm"] = pages[base + "m2.htm"].replace("大学の議題", "新しい議題")
        raw, _, _ = self.run_main(good_index.replace("/t/g2.htm", "https://attacker.example/g"), pages, pending)
        self.assertEqual((raw[0]["agenda"], raw[0]["minutesStatus"]), (["新しい議題"], "pending"))

    def test_known_meeting_keeps_its_date_when_the_heading_date_turns_bad(self) -> None:
        """見出しの日付が異常になっても、収集済みの会議は前回の日付で残り、他の会議の収集も続く。"""
        base = "https://www.mext.go.jp/t/"
        row = '<h3>{} 第{}回</h3><ul><li><a href="/t/m{}.htm">配付資料</a></li></ul>'
        pages = {base + "m2.htm": "<h1>第2回</h1><h2>議題</h2><ul><li>大学の議題</li></ul><h2>資料</h2>", base + "m1.htm": "<h1>第1回</h1>"}
        first, _, _ = self.run_main(row.format("令和8年12月2日", 2, 2), pages)
        self.assertEqual(first[0]["date"], "2026-12-02")
        for bad in ("令和80年1月1日", "令和8年13月45日", "日付未記載"):
            for reachable in (True, False):
                with self.subTest(bad=bad, reachable=reachable):
                    site = pages if reachable else {base + "m1.htm": pages[base + "m1.htm"]}
                    raw, _, _ = self.run_main(row.format(bad, 2, 2) + row.format("令和8年12月1日", 1, 1), site, first)
                    self.assertEqual({m["id"]: m["date"] for m in raw}, {"t-1": "2026-12-01", "t-2": "2026-12-02"})
                    self.assertEqual(next(m for m in raw if m["id"] == "t-2")["agenda"], ["大学の議題"])

    def test_one_broken_row_never_disturbs_other_known_meetings(self) -> None:
        """同じ回次が複数の期にある会議体でも、1件のリンク・日付・回次の異常で、IDの入れ替わりや二重掲載が起きない。"""
        base = "https://www.mext.go.jp/t/"
        extra = base + "old.htm"

        def section(key: str, number: int, day: str) -> str:
            links = "".join(f'<li><a href="/t/{key}{k}.htm">{label}</a></li>' for k, label in (("m", "配付資料"), ("g", "議事録"), ("n", "開催案内")))
            return f"<h3>{day} 第{number}回</h3><ul>{links}</ul>"

        def item(key: str, number: int, day: str) -> str:
            return f'<li><a href="/t/{key}m.htm">{day} 第{number}回</a></li>'

        known = (("a", 7, "令和8年10月26日"), ("b", 6, "令和8年9月1日"), ("c", 7, "令和6年5月13日"), ("d", 6, "令和6年4月1日"))
        pages = {}
        for key, number, _ in known:
            pages[f"{base}{key}m.htm"] = f"<h1>{key}</h1><h2>議題</h2><ul><li>大学の議題{key}</li></ul><h2>資料</h2>"
            pages[f"{base}{key}g.htm"] = f"<p>議事録の本文{key}</p>"
            pages[f"{base}{key}n.htm"] = "<p>案内</p>"
        fields = ("id", "date", "agenda", "documents", "materialsUrl", "minutesUrl", "noticeUrl", "minutesStatus")

        def view(raw: list[dict]) -> dict:
            return {m["id"]: {f: m.get(f) for f in fields} for m in raw}

        for make in (section, item):
            rows = [make(*k) for k in known]

            def run(r: list[str], previous: list[dict] | None, excerpts: dict | None, dated: bool = False) -> dict:
                site = {**pages, extra: r[2] + r[3]}
                if dated:
                    site = {u: h.replace("<h1>", "<h1>令和5年2月3日 ") for u, h in site.items()}
                raw, report, _ = self.run_main(r[0] + r[1], site, previous, excerpts=excerpts, extraGijiListUrls=[{"url": extra, "term": "第12期"}])
                self.raw, self.report = raw, report
                return view(raw)

            before = run(rows, None, None)
            first, excerpts = self.raw, self.excerpts
            self.assertEqual(set(before), {"t-7", "t-6", "t-7-20240513", "t-6-20240401"})
            self.assertEqual(run(rows, first, excerpts), before)
            broken = []
            for i, text in enumerate(rows):
                for m in re.finditer(r'href="([^"]+)"', text):
                    for bad in ("http://[x/a.htm", "https://attacker.example/y.htm", "javascript:alert(1)"):
                        broken.append((f"{i} {m.group(1)} -> {bad}", i, text[:m.start(1)] + bad + text[m.end(1):]))
                for pattern, value in ((r"令和\d+年\d+月\d+日", "令和80年1月1日"), (r"令和\d+年\d+月\d+日", "令和8年13月45日"), (r"第\d+回", "第99999回")):
                    broken.append((f"{i} {value}", i, re.sub(pattern, value, text)))
            for label, i, text in broken:
                with self.subTest(form=make.__name__, change=label):
                    after = run([*rows[:i], text, *rows[i + 1:]], first, excerpts)
                    self.assertEqual(len(self.raw), 4)
                    self.assertEqual(after, before)
                    self.assertEqual(self.excerpts, excerpts)
            # 資料ページから別の日付が読める時も、同じ会議が別IDで二重に載らない
            after = run([*rows[:2], re.sub(r"令和\d+年\d+月\d+日", "令和80年1月1日", rows[2]), rows[3]], first, excerpts, dated=True)
            self.assertEqual((len(self.raw), set(after)), (4, set(before)))

        # 新しい期が始まって同じ回次が増えても、収集済みの会議のIDは変わらない
        rows = [section(*k) for k in known]
        pages[f"{base}em.htm"] = "<h1>e</h1>"
        raw, _, _ = self.run_main('<h3>令和8年12月1日 第7回</h3><ul><li><a href="/t/em.htm">配付資料</a></li></ul>' + rows[0], {**pages, extra: rows[2]}, first, extraGijiListUrls=[extra])
        after = {m["id"]: m["materialsUrl"][len(base):] for m in raw}
        self.assertEqual(after, {"t-7-20261201": "em.htm", "t-7": "am.htm", "t-7-20240513": "cm.htm", "t-6": "bm.htm", "t-6-20240401": "dm.htm"})

    def test_report_lists_meetings_that_left_the_official_index(self) -> None:
        def old(n: int, day: str, url: str) -> dict:
            return {"id": f"t-{n}", "councilId": "t", "councilName": "試験部会", "sessionNumber": n, "heading": f"第{n}回", "date": day,
                    "sourceIndexUrl": INDEX, "materialsUrl": url, "minutesUrl": None, "noticeUrl": None, "agenda": [], "documents": []}

        base = "https://www.mext.go.jp/t/"
        previous = [
            old(9, "2026-11-20", base + "m9.htm"),  # 一覧の期間内なのに消えた
            old(1, "2026-10-01", base + "m1.htm"),  # 一覧が古い回を載せなくなっただけ
            old(8, "2026-11-10", base + "m3.htm"),  # 同じページが別の番号で載っている
        ]
        index = (
            '<h3>令和8年12月1日 第4回</h3><ul><li><a href="/t/m4.htm">配付資料</a></li></ul>'
            '<h3>令和8年11月1日 第3回</h3><ul><li><a href="/t/m3.htm">配付資料</a></li></ul>'
        )
        raw, report, _ = self.run_main(index, {base + "m4.htm": "<h1>x</h1>", base + "m3.htm": "<h1>x</h1>"}, previous)
        self.assertEqual({m["id"] for m in raw}, {"t-1", "t-3", "t-4", "t-8", "t-9"})  # 記録は消さない
        self.assertEqual(report["delistedMeetings"], ["t-9"])

    def test_one_slow_page_is_held_and_the_rest_continues(self) -> None:
        index = (
            '<h3>令和8年12月2日 第2回</h3><ul><li><a href="/t/m2.htm">配付資料</a></li></ul>'
            '<h3>令和8年12月1日 第1回</h3><ul><li><a href="/t/m1.htm">配付資料</a></li></ul>'
        )
        real = collect.parse_materials_page_html

        def parse(url: str, body: str) -> dict:
            if url.endswith("m2.htm"):
                raise TimeoutError("parse")
            return real(url, body)

        with mock.patch.object(collect, "parse_materials_page_html", side_effect=parse):
            raw, _, _ = self.run_main(index, {"https://www.mext.go.jp/t/m2.htm": "x", "https://www.mext.go.jp/t/m1.htm": "<h1>第1回</h1>"})
        self.assertEqual({m["id"] for m in raw}, {"t-1", "t-2"})


    def test_a_failed_parse_is_not_remembered_as_checked(self) -> None:
        """解析に失敗した内容の ETag を残さず、次回に取り直せるようにする。"""
        base = "https://www.mext.go.jp/t/"
        index = (
            '<h3>令和8年12月2日 第2回</h3><ul><li><a href="/t/m2.htm">配付資料</a></li><li><a href="/t/g2.htm">議事録</a></li></ul>'
            '<h3>令和8年12月1日 第1回</h3><ul><li><a href="/t/m1.htm">配付資料</a></li></ul>'
        )
        pages = {base + "m2.htm": "<h1>第2回</h1>", base + "g2.htm": "<p>議事録</p>", base + "m1.htm": "<h1>第1回</h1>"}
        real_page, real_text = collect.parse_materials_page_html, collect.extract_section_text

        def page(url: str, body: str) -> dict:
            if url.endswith("m2.htm"):
                raise TimeoutError("parse")
            return real_page(url, body)

        def text(body: str) -> str:
            if "議事録" in body:
                raise TimeoutError("parse")
            return real_text(body)

        with mock.patch.object(collect, "parse_materials_page_html", side_effect=page), mock.patch.object(collect, "extract_section_text", side_effect=text):
            raw, _, _ = self.run_main(index, pages, etag='"new"')
        failed = {m["id"]: m for m in raw}["t-2"]
        self.assertNotIn("materials", failed["httpMeta"])
        self.assertNotIn("minutes", failed["httpMeta"])
        self.assertEqual({m["id"]: m for m in raw}["t-1"]["httpMeta"]["materials"]["etag"], '"new"')

        # 前回値がある会議は、前回の印のまま残す
        kept = {**failed, "pageTitle": "前回", "agenda": ["前回の議題"], "httpMeta": {"materials": {"etag": '"old"'}, "minutes": {"etag": '"old"'}}}
        with mock.patch.object(collect, "parse_materials_page_html", side_effect=page), mock.patch.object(collect, "extract_section_text", side_effect=text):
            raw, _, _ = self.run_main(index, pages, [kept], etag='"new"')
        again = {m["id"]: m for m in raw}["t-2"]
        self.assertEqual(again["pageTitle"], "前回")
        self.assertEqual(again["httpMeta"]["materials"]["etag"], '"old"')
        self.assertEqual(again["httpMeta"]["minutes"]["etag"], '"old"')

        # 解析できれば取り込み、新しい印を残す
        raw, _, _ = self.run_main(index, pages, [again], etag='"new"')
        done = {m["id"]: m for m in raw}["t-2"]
        self.assertEqual(done["pageTitle"], "第2回")
        self.assertEqual(done["httpMeta"]["materials"]["etag"], '"new"')
        self.assertEqual(done["httpMeta"]["minutes"]["etag"], '"new"')


class OtherCollectorsTest(unittest.TestCase):
    def test_one_absurd_session_number_does_not_lose_the_council(self) -> None:
        """桁の多すぎる回次が1件あっても、内閣府系の会議体の残りは取れる。"""
        year = collect_cabinet.datetime.now(collect_cabinet.JST).year
        day = f"{year}年1月%d日"
        link = '<a href="/jp/a/b%d.html">大学の議題</a>'

        def rows(tag: str, *cells: str) -> str:
            return "".join(
                f"<tr>{''.join(f'<{tag}>{c}</{tag}>' for c in (cell.replace('@N', n).replace('@D', day % d).replace('@L', link % d) for cell in cells))}</tr>"
                for d, n in ((3, "9" * 5000), (2, "99999"), (1, "7"))
            )

        def blocks(text: str) -> str:
            return "".join(text.replace("@N", n).replace("@D", day % d).replace("@L", link % d) for d, n in ((3, "9" * 5000), (2, "99999"), (1, "7")))

        cas = ("t", "試験", "試験", "試験", "https://www.cas.go.jp/x.html")
        cases = {
            "csti": (collect_cabinet.collect_csti, (), '<a href="giji_r8.html">x</a>' + rows("td", "第@N回 @D @L")),
            "cas_table": (collect_cabinet.collect_cas_table, cas, '<table class="tbl_giji">' + rows("td", "第@N回", "@D", "@L") + "</table>"),
            "digital": (
                collect_cabinet.collect_digital_ai_reform, (),
                "<h2>決定事項等</h2>" + blocks('<li>第@N回<ul><li><a href="/d.pdf">決定</a></li></ul></li>')
                + "<h2>開催状況</h2>" + blocks('<a href="/councils/ai_digital/x">第@N回 @D</a>'),
            ),
            "kisei": (collect_cabinet.collect_kisei_kaikaku, (), rows("td", "第@N回", "@D", "@L", "")),
            "chiiki": (collect_cabinet.collect_chiiki_daigakuhou, (), blocks('<li>第@N回 @D <a href="/chiiki_daigakuhou/a.html">資料</a></li>')),
            "shimon": (collect_cabinet.collect_keizai_shimon, (), rows("td", "第@N回 @D", "@L")),
            "wg7": (collect_cabinet.collect_keizai_shimon_wg7, (), blocks("<h3>第@N回</h3><p>@D</p>@L")),
            "seicho": (collect_cabinet.collect_nippon_seicho, (), rows("td", "第@N回", "@D", "@L") + '<a href="/u.pdf">大学の資料</a>'),
        }
        for name, (collector, args, page) in cases.items():
            with self.subTest(name), mock.patch.object(collect_cabinet, "fetch_html", return_value=page), mock.patch.object(collect_cabinet.time, "sleep"):
                self.assertEqual({m["sessionNumber"] for m in collector(*args, {})}, {7})
        source = Path(collect_cabinet.__file__).read_text(encoding="utf-8")
        self.assertNotRegex(source, r"int\(m_num")

    def test_skipped_cabinet_row_keeps_its_previous_record(self) -> None:
        """日付や回次が異常で飛ばした会議は、収集に失敗した時と同じく前回の記録を残す。"""
        def table(*rows: tuple[str, str]) -> str:
            return '<table class="tbl_giji">' + "".join(f'<tr><td>第{n}回</td><td>{d}</td><td><a href="/m{n[:2]}.html">資料</a></td></tr>' for n, d in rows) + "</table>"

        def run(html: str, root: Path) -> dict:
            def fetch(url: str, *_a: object, **_k: object) -> str:
                if url.endswith("/kyouikumirai/kaisai.html"):
                    return html
                raise urllib.error.URLError("offline")

            with (
                mock.patch.object(collect_cabinet, "OUT_PATH", root / "cabinet.json"),
                mock.patch.object(collect_cabinet, "fetch_html", side_effect=fetch),
                mock.patch.object(collect_cabinet.time, "sleep"),
            ):
                collect_cabinet.main()
            return json.loads((root / "cabinet.json").read_text(encoding="utf-8"))

        first, second = ("1", "令和4年1月1日"), ("2", "令和4年1月2日")
        for bad in (("2", "令和4年13月45日"), ("9" * 5000, "令和4年1月2日")):
            with self.subTest(bad=bad[0][:3]), tempfile.TemporaryDirectory() as tmp:
                before = {m["id"]: m for m in run(table(first, second), Path(tmp))["meetings"]}
                self.assertEqual(set(before), {"kyouiku-mirai-1", "kyouiku-mirai-2"})
                out = run(table(first, bad), Path(tmp))
                self.assertEqual({m["id"]: m for m in out["meetings"]}, before)
                self.assertIn("kyouiku-mirai", [e["councilId"] for e in out["collectErrors"] if "invalid" in e["error"]])
                self.assertNotIn("kyouiku-mirai", [e["councilId"] for e in run(table(first, second), Path(tmp))["collectErrors"]])

    def test_bad_link_does_not_rename_or_filter_out_a_known_cabinet_meeting(self) -> None:
        """会議IDや関連判定がリンクに依存する会議体でも、リンクが不正になった会議は前回の記録を残す。"""
        page = '<h3>議題</h3><ul><li>大学の人材育成</li></ul><a href="/doc/s1.pdf">資料1</a>'

        def kisei(*rows: tuple[str, str]) -> str:
            return "".join(f'<tr><td>第1回</td><td>令和4年1月1日</td><td>{t}<a href="{h}">資料</a></td><td></td></tr>' for t, h in rows)

        def seicho(*rows: tuple[str, str]) -> str:
            return "".join(f'<tr><td>第{n}回</td><td>令和4年1月{n}日</td><td><a href="{h}">資料</a></td></tr>' for n, h in rows)

        def run(marker: str, html: str, root: Path) -> dict:
            def fetch(url: str, *_a: object, **_k: object) -> str:
                if url.endswith(marker):
                    return html
                if "/ok/" in url and sg.official_url(url):
                    return page
                raise urllib.error.URLError("offline")

            with (
                mock.patch.object(collect_cabinet, "OUT_PATH", root / "cabinet.json"),
                mock.patch.object(collect_cabinet, "fetch_html", side_effect=fetch),
                mock.patch.object(collect_cabinet.time, "sleep"),
            ):
                collect_cabinet.main()
            return json.loads((root / "cabinet.json").read_text(encoding="utf-8"))

        a, b = ("大学の設置基準", "/ok/220101a/x.html"), ("私学の入学金", "/ok/220101b/x.html")
        one, two = ("1", "/ok/s1/x.html"), ("2", "/ok/s2/x.html")
        cases = (("/kisei/meeting/meeting.html", kisei, a, b), ("/nipponseichosenryaku/index.html", seicho, one, two))
        for marker, table, first, second in cases:
            for bad in ("http://[x/ok/", "https://attacker.example/ok/zzz/x.html", "javascript:alert(1)"):
                for broken in ([first, (second[0], bad)], [(first[0], bad), second], [(first[0], bad), (second[0], bad)]):
                    with self.subTest(marker=marker, broken=broken), tempfile.TemporaryDirectory() as tmp:
                        before = {m["id"]: m for m in run(marker, table(first, second), Path(tmp))["meetings"]}
                        self.assertEqual(len(before), 2)
                        self.assertTrue(all(m["documents"] and m["materialsUrl"] for m in before.values()))
                        after = run(marker, table(*broken), Path(tmp))["meetings"]
                        self.assertEqual(len(after), 2)
                        self.assertEqual({m["id"]: m for m in after}, before)
        # 前回に無い会議は、同じ日付の別の会議の記録で置き換えない
        with tempfile.TemporaryDirectory() as tmp:
            run(cases[0][0], kisei(a), Path(tmp))
            after = run(cases[0][0], kisei(a, (b[0], "http://[x/")), Path(tmp))["meetings"]
            self.assertEqual([(m["agenda"][0][:2], bool(m["materialsUrl"])) for m in sorted(after, key=lambda m: m["id"], reverse=True)], [("大学", True), ("私学", False)])

    def test_one_invalid_diet_date_does_not_lose_the_house(self) -> None:
        house = collect_diet.COMMITTEES[0][0]

        def rec(iid: str, day: object) -> dict:
            return {"issueID": iid, "date": day, "session": 222, "issue": "第4号", "speechRecord": []}

        old = {"id": "diet-x-known", "issueID": "known", "house": house, "date": "2020-01-01", "councilId": "diet-mext", "agenda": ["既存"], "minutesUrl": "https://kokkai.ndl.go.jp/txt/known"}
        for bad in ("2098-01-01", "2026-13-45", "x", 5):
            with self.subTest(bad=bad), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "diet.json"
                path.write_text(json.dumps({"meetings": [old]}), encoding="utf-8")
                api = {"numberOfRecords": 3, "meetingRecord": [rec("good", "2026-11-11"), rec("known", bad), rec("new", bad)]}
                with (
                    mock.patch.object(collect_diet, "OUT_PATH", path),
                    mock.patch.object(collect_diet, "COMMITTEES", collect_diet.COMMITTEES[:1]),
                    mock.patch.object(collect_diet, "fetch_json", side_effect=lambda url, *_a, **_k: api),
                    mock.patch.object(collect_diet.time, "sleep"),
                ):
                    collect_diet.main()
                out = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual({m["issueID"]: m["date"] for m in out["meetings"]}, {"good": "2026-11-11", "known": "2020-01-01"})
                self.assertEqual(next(m for m in out["meetings"] if m["issueID"] == "known"), old)
                self.assertIn("invalid date: new", out["collectErrors"][0]["error"])

    def test_every_saved_diet_date_is_accepted(self) -> None:
        for m in json.loads((ROOT / "data/raw/diet_archive.json").read_text(encoding="utf-8"))["meetings"]:
            self.assertEqual(sg.checked_iso_date(m["date"]), m["date"])

    def test_numbers_and_unencodable_text(self) -> None:
        for value, want in (("12", 12), (12, 12), (" 7 ", 7), ("9" * 5000, None), ("12345", None), ("", None), (None, None), ("-1", None), ([], None)):
            with self.subTest(value=str(value)[:8]):
                self.assertEqual(sg.bounded_int(value), want)
        self.assertEqual(collect_cabinet.session_or_next("第3回", 9), 3)
        self.assertEqual(collect_cabinet.session_or_next("臨時会", 9), 9)
        self.assertIsNone(collect_cabinet.session_or_next("第99999回", 9))
        collect.normalize_text("本文\ud800").encode("utf-8")  # 例外にならない
        self.assertEqual(collect.normalize_text("本文\U0001f600"), "本文\U0001f600")

    def test_one_malformed_link_does_not_lose_the_page(self) -> None:
        self.assertEqual(sg.join_url("https://www.mext.go.jp/a/b.htm", "../c.pdf"), "https://www.mext.go.jp/c.pdf")
        self.assertEqual(sg.official_url(sg.join_url("https://www.mext.go.jp/", "http://[x/a.pdf")), "")
        page = '<a href="http://[x/a.pdf">壊れた資料</a><a href="/ok.pdf">資料1</a>'
        with mock.patch.object(collect_cabinet, "fetch_html", return_value=page):
            _, docs = collect_cabinet.parse_pdfs_and_agenda("https://www8.cao.go.jp/x/")
        meeting = {"id": "x", "documents": docs}
        self.assertEqual(sg.sanitize_meeting_urls(meeting), ["documents"])
        self.assertEqual([d["url"] for d in meeting["documents"]], ["https://www8.cao.go.jp/ok.pdf"])
        body = (
            '<h3>平成20年1月2日 第2回</h3><ul><li><a href="http://[x/m.htm">配付資料</a></li><li><a href="/20100101000000/http://www.mext.go.jp/g2.htm">議事録</a></li></ul>'
            '<h3>平成20年1月1日 第1回</h3><ul><li><a href="/20100101000000/http://www.mext.go.jp/m1.htm">配付資料</a></li></ul>'
        )
        council = {"id": "t", "name": "試験部会", "fullName": "試験部会", "category": "中教審", "indexUrl": INDEX}
        entries = collect_warp.parse_warp_index_entries(council, "123", "https://warp.ndl.go.jp/1/20100101000000/http://www.mext.go.jp/", body)
        self.assertEqual([e["sessionNumber"] for e in entries], [2, 1])

    def test_sanitize_meeting_urls(self) -> None:
        m = {
            "id": "x-1", "materialsUrl": "https://attacker.example/", "minutesUrl": "http://www.mof.go.jp/a", "noticeUrl": None,
            "documents": [{"title": "a", "url": "javascript:x"}, {"title": "b", "url": "https://www.mof.go.jp/b.pdf"}, "壊れた項目"],
        }
        dropped = sg.sanitize_meeting_urls(m)
        self.assertIsNone(m["materialsUrl"])
        self.assertEqual(m["minutesUrl"], "https://www.mof.go.jp/a")
        self.assertEqual(m["documents"], [{"title": "b", "url": "https://www.mof.go.jp/b.pdf"}])
        self.assertEqual(sorted(dropped), ["documents", "materialsUrl"])

    def test_other_collectors_keep_the_previous_record_too(self) -> None:
        old = {"id": "a", "materialsUrl": "https://www.cao.go.jp/a", "minutesUrl": None, "agenda": ["前回"], "documents": [{"title": "x", "url": "https://www.cao.go.jp/x.pdf"}]}
        rows = [
            {"id": "a", "materialsUrl": "about:invalid", "minutesUrl": None, "agenda": [], "documents": []},
            {"id": "b", "materialsUrl": "https://attacker.example/", "agenda": ["新規"], "documents": []},
        ]
        kept, refused = sg.sanitize_meetings(rows, {"a": old})
        self.assertEqual(refused, 2)
        self.assertEqual(kept[0], old)
        self.assertEqual(kept[1], {"id": "b", "materialsUrl": None, "agenda": ["新規"], "documents": []})
        # 前回は無かった議事録リンクが不正なだけなら、今回の内容を使う
        row = {**old, "agenda": ["更新"], "minutesUrl": "javascript:x"}
        kept, _ = sg.sanitize_meetings([row], {"a": old})
        self.assertEqual((kept[0]["agenda"], kept[0]["minutesUrl"]), (["更新"], None))

    def test_warp_archive_keeps_saved_meetings_that_were_not_found(self) -> None:
        saved = [{"id": f"t-{n}", "councilId": "t", "sessionNumber": n, "date": f"2010-01-0{n}", "materialsUrl": f"https://warp.ndl.go.jp/{n}"} for n in (1, 2, 3)]
        council = {"id": "t", "name": "試験", "fullName": "試験", "category": "中教審"}
        entry = {**saved[0], "agenda": ["今回"]}
        for links in (["https://warp.ndl.go.jp/x"], [], OSError("down")):
            with self.subTest(links=links), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / "sources.json").write_text(json.dumps({"councils": [council]}), encoding="utf-8")
                (root / "live.json").write_text(json.dumps({"meetings": [{"id": "t-3"}]}), encoding="utf-8")
                (root / "warp.json").write_text(json.dumps({"meetings": saved}), encoding="utf-8")
                with (
                    mock.patch.object(collect_warp, "SOURCES_PATH", root / "sources.json"),
                    mock.patch.object(collect_warp, "LIVE_RAW_PATH", root / "live.json"),
                    mock.patch.object(collect_warp, "OUT_PATH", root / "warp.json"),
                    mock.patch.object(collect_warp, "extract_warp_links_from_live", side_effect=[links]),
                    mock.patch.object(collect_warp, "fetch_warp_inner", return_value=("1", "https://warp.ndl.go.jp/x", "")),
                    mock.patch.object(collect_warp, "parse_warp_index_entries", return_value=[entry]),
                    mock.patch.object(sys, "argv", ["collect_warp.py"]),
                ):
                    collect_warp.main()
                out = json.loads((root / "warp.json").read_text(encoding="utf-8"))["meetings"]
                self.assertEqual(out, [saved[1], saved[0]])

    def test_public_comment_feed_ignores_unofficial_links(self) -> None:
        kw = collect_regulatory.HIGHER_ED_KEYWORDS[0]

        def rss(link: str) -> str:
            return (
                '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">'
                f"<item><title>{kw}</title><link>{link}</link><description>d</description></item></rdf:RDF>"
            )

        good = "https://public-comment.e-gov.go.jp/pcm/detail?id=100000001"
        existing = [{"caseId": "9", "url": "javascript:alert(1)", "title": kw, "status": "open"}]
        for link, want in (("javascript:alert(1)//123456789", []), (good, [good])):
            with self.subTest(link=link), mock.patch.object(collect_regulatory, "fetch_text", return_value=rss(link)):
                items, meta = collect_regulatory.collect_public_comments(existing)
                self.assertEqual([i["url"] for i in items], want)
                self.assertGreaterEqual(meta["refusedLinks"], 1)


class CabinetKeepsKnownMeetingsTest(unittest.TestCase):
    """内閣府系の全会議体で、1件のリンク・日付・回次が壊れても、収集済みの会議を前回の記録のまま残す。"""

    YEAR = collect_cabinet.datetime.now(collect_cabinet.JST).year
    BAD_LINKS = ("http://[x/a", "https://attacker.example/zz/y.html", "javascript:alert(1)")
    DETAIL = '<h3>議題</h3><ul><li>大学の人材育成</li></ul><h3>資料</h3><a href="/doc/s1.pdf">資料1</a>'
    ROW3 = '<tr><td>第@N回</td><td>@D</td><td>@M</td><td>@G</td></tr>'
    # 会議体ごとの（一覧ページの末尾, 1会議の行, 前後の囲み）
    COUNCILS = {
        "kyouiku-mirai": ("/kyouikumirai/kaisai.html", ROW3, '<table class="tbl_giji">%s</table>'),
        "digital-gyozai": ("/digital_gyozaikaikaku/index.html", ROW3, '<table class="tbl_giji">%s</table>'),
        "zaisei-shingi": ("/sub-of_fiscal_system/proceedings/index.html", '<tr><td>@D</td><td>文教・科学技術</td><td><a href="/material/@N.html">提出資料</a></td><td>@G</td></tr>', "%s"),
        "kisei-kaikaku": ("/kisei/meeting/meeting.html", '<tr><td>第@N回</td><td>@D</td><td>大学の設置基準@N @M</td><td>@G</td></tr>', "%s"),
        "chiiki-daigakuhou": ("/sousei/meeting/index.html", '<li>第@N回 @D <a href="/ok/chiiki_daigakuhou/@N.html">資料</a> @G</li>', "<ul>%s</ul>"),
        "keizai-shimon": (f"/minutes/{YEAR}/index.html", '<tr><td>第@N回 @D</td><td>大学 @M</td><td></td><td>@G</td></tr>', "%s"),
        "keizai-shimon-wg7": ("/reform/wg7/index.html", '<h3>第@N回</h3><p>@D</p>@M @G', "%s"),
        "csti-yusikisha": (f"/yusikisha/index{YEAR}.html", '<tr><td>@D</td><td>大学の研究力</td><td>@M</td><td>@G</td></tr>', "%s"),
        "nippon-seicho": ("/nipponseichosenryaku/index.html", ROW3, "%s"),
    }

    def row(self, template: str, number: int, day: int | None = None) -> str:
        out = template.replace("@M", '<a href="/ok/@N/m.html">資料</a>').replace("@G", '<a href="/ok/@N/g.pdf">議事録</a>')
        return out.replace("@D", f"{self.YEAR}年1月{day or number}日").replace("@N", str(number))

    def run_main(self, site: dict[str, str], root: Path) -> dict:
        def fetch(url: str, *_a: object, **_k: object) -> str:
            if not sg.official_url(url):
                raise ValueError("unofficial URL")
            page = next((html for end, html in site.items() if url.endswith(end)), None)
            if page is not None:
                return page
            return self.DETAIL if re.search(r"/(ok|material)/", url) else "<html></html>"

        with (
            mock.patch.object(collect_cabinet, "OUT_PATH", root / "cabinet.json"),
            mock.patch.object(collect_cabinet, "fetch_html", side_effect=fetch),
            mock.patch.object(collect_cabinet.time, "sleep"),
        ):
            collect_cabinet.main()
        return json.loads((root / "cabinet.json").read_text(encoding="utf-8"))

    def check(self, cid: str, good: dict[str, str], broken: list[tuple[str, dict[str, str]]], count: int = 2) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = self.run_main(good, root)
            before = {m["id"]: m for m in first["meetings"]}
            self.assertEqual((len(before), {m["councilId"] for m in before.values()}), (count, {cid}))
            self.assertTrue(all(m["materialsUrl"] and m["minutesUrl"] and m["documents"] for m in before.values()), before)
            saved = (root / "cabinet.json").read_text(encoding="utf-8")
            again = self.run_main(good, root)
            self.assertEqual(({m["id"]: m for m in again["meetings"]}, again["collectErrors"]), (before, []))
            self.assertTrue(broken)
            for label, site in broken:
                with self.subTest(cid=cid, change=label):
                    (root / "cabinet.json").write_text(saved, encoding="utf-8")
                    after = self.run_main(site, root)["meetings"]
                    self.assertEqual(len(after), count)
                    # 有識者議員会合には公式の回次が無く、並び順の番号なので比べない。
                    skip = {"sessionNumber"} if cid == "csti-yusikisha" else set()
                    self.assertEqual(*({m["id"]: {k: v for k, v in m.items() if k not in skip} for m in ms} for ms in (after, before.values())))

    def broken_rows(self, rows: list[str]) -> list[tuple[str, list[str]]]:
        out = []
        for i, text in enumerate(rows):
            for m in re.finditer(r'href="([^"]+)"', text):
                for bad in self.BAD_LINKS:
                    out.append((f"row{i} {m.group(1)} -> {bad}", [*rows[:i], text[:m.start(1)] + bad + text[m.end(1):], *rows[i + 1:]]))
            for pattern, value in ((r"\d+年1月\d+日", "令和80年1月1日"), (r"\d+年1月\d+日", "令和8年13月45日"), (r"第\d+回", "第99999回")):
                if re.search(pattern, text):
                    out.append((f"row{i} {value}", [*rows[:i], re.sub(pattern, value, text), *rows[i + 1:]]))
        return out

    def test_every_table_council(self) -> None:
        for cid, (end, template, wrap) in self.COUNCILS.items():
            rows = [self.row(template, 1), self.row(template, 2)]
            self.check(cid, {end: wrap % "".join(rows)}, [(label, {end: wrap % "".join(r)}) for label, r in self.broken_rows(rows)])

    def test_two_meetings_on_the_same_day(self) -> None:
        end, template, wrap = self.COUNCILS["kisei-kaikaku"]
        rows = [self.row(template, 1, 5), self.row(template, 2, 5)]
        self.check("kisei-kaikaku", {end: wrap % "".join(rows)}, [(label, {end: wrap % "".join(r)}) for label, r in self.broken_rows(rows)])

    def test_csti(self) -> None:
        template = '<tr><td>第@N回 @D</td><td><a href="/ok/@N/g.pdf">議事要旨</a> <a href="/ok/@N/haihu.html">配布資料</a></td></tr><tr><td><ol><li>大学の議題</li></ol></td></tr>'
        years = ['<a href="giji_r7.html">令和7年</a>', '<a href="giji_r8.html">令和8年</a>']
        rows = [self.row(template, 1), self.row(template, 2)]

        def site(y: list[str], r: list[str]) -> dict[str, str]:
            return {"/cstp/giji.html": "".join(y), "/giji_r7.html": r[0], "/giji_r8.html": r[1]}

        broken = [(label, site(years, r)) for label, r in self.broken_rows(rows)]
        broken += [(label, site(y, rows)) for label, y in self.broken_rows(years)]
        self.check("csti-plenary", site(years, rows), broken)

    def test_digital_agency(self) -> None:
        rows = [f'<li><a href="/councils/ai_digital/s{n}">第{n}回 {self.YEAR}年1月{n}日</a></li>' for n in (1, 2)]
        pages = [f'<h2>議事次第</h2><p>大学の議題</p><h2>資料</h2><li><a href="/d/{n}.pdf">資料</a></li><li><a href="/d/g{n}.pdf">議事録</a></li>' for n in (1, 2)]

        def site(r: list[str], p: list[str]) -> dict[str, str]:
            return {"/councils/ai_digital": "<h2>開催状況</h2>" + "".join(r), "/ai_digital/s1": p[0], "/ai_digital/s2": p[1]}

        broken = [(label, site(r, pages)) for label, r in self.broken_rows(rows)]
        broken += [(label, site(rows, p)) for label, p in self.broken_rows(pages) if "/d/g" in label]
        self.check("ai-digital-kaikaku", site(rows, pages), broken)

    def test_ordinary_changes_are_still_followed(self) -> None:
        """不正が無い時の動き: 一覧から消えた会議は残さず、外されたリンクは外し、IDの変更は置き換える。"""
        end, template, wrap = self.COUNCILS["kisei-kaikaku"]
        rows = [self.row(template, 1), self.row(template, 2)]
        for label, after, want in (
            ("取り下げ", [rows[0]], [("kisei-kaikaku-%d0101-1", True)]),
            ("議事録の取り下げ", [rows[0], rows[1].replace('<a href="/ok/2/g.pdf">議事録</a>', "")], [("kisei-kaikaku-%d0101-1", True), ("kisei-kaikaku-%d0102-2", False)]),
            ("資料の置き場所の変更", [rows[0], rows[1].replace("/ok/2/m", "/ok/new/m")], [("kisei-kaikaku-%d0101-1", True), ("kisei-kaikaku-%d0102-new", True)]),
        ):
            with self.subTest(label), tempfile.TemporaryDirectory() as tmp:
                self.run_main({end: wrap % "".join(rows)}, Path(tmp))
                out = self.run_main({end: wrap % "".join(after)}, Path(tmp))
                self.assertEqual(sorted((m["id"], bool(m["minutesUrl"])) for m in out["meetings"]), [(i % self.YEAR, g) for i, g in want])
                self.assertEqual(out["collectErrors"], [])

    def test_missing_mof_warp_link_keeps_archived_rows(self) -> None:
        end, template, wrap = self.COUNCILS["zaisei-shingi"]
        warp = '<a href="https://warp.ndl.go.jp/1/2/https://www.mof.go.jp/x/proceedings/index.html">過去</a>'
        old = self.row(template, 1).replace(f"{self.YEAR}年", "2019年").replace("2019年", "平成31年")
        with tempfile.TemporaryDirectory() as tmp:
            live = wrap % self.row(template, 2)
            first = self.run_main({"/x/proceedings/index.html": old, end: warp + live}, Path(tmp))
            self.assertEqual([m["sourceArchive"] for m in first["meetings"]], [None, "ndl-warp"])
            out = self.run_main({"/x/proceedings/index.html": old, end: warp.replace("https://warp", "javascript:warp") + live}, Path(tmp))
            self.assertEqual(out["meetings"], first["meetings"])
            self.assertTrue(out["collectErrors"][0]["auxiliary"])


if __name__ == "__main__":
    unittest.main()
