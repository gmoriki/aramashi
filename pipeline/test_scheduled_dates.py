#!/usr/bin/env python3
"""開催日が過ぎた開催案内と、未来の日付を持つ会議の書き出しの回帰テスト。"""

from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path
from xml.etree import ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_ai_exports as exports  # noqa: E402

NOW = "2026-12-22T02:41:46+09:00"


def meeting(mid: str, date: str, status: str = "scheduled") -> dict:
    return {
        "id": mid, "councilId": "c", "councilName": "会", "sessionNumber": 1, "date": date,
        "minutesStatus": status, "headline": mid, "documents": [], "themes": ["t"], "departments": [], "agenda": [],
    }


def dataset(*meetings: dict) -> dict:
    return {
        "site": {"title": "あらまし", "subtitle": "x"}, "collectedAt": NOW, "generatedAt": NOW,
        "themes": [{"slug": "t", "title": "T", "latestDate": "2026-12-25"}, {"slug": "u", "title": "U", "latestDate": "2026-11-01"}],
        "councils": [], "meetings": list(meetings),
    }


class ScheduledDatesTest(unittest.TestCase):
    def test_only_today_or_later_is_called_upcoming(self) -> None:
        for date, label in (("2026-12-21", "開催済（資料未公開）"), ("2026-12-22", "開催予定"), ("2026-12-25", "開催予定"), ("", "開催予定")):
            self.assertEqual(exports.status_label_ja(meeting("m", date), today="2026-12-22"), label, date)
        self.assertEqual(exports.status_label_ja(meeting("m", "2020-12-01")), "開催済（資料未公開）")
        self.assertEqual(exports.status_label_ja(meeting("m", "2020-12-01", "pending"), today="2026-12-22"), "資料公開（議事録前）")

    def test_sitemap_never_claims_a_future_modification(self) -> None:
        xml = exports.render_sitemap(dataset(meeting("future", "2026-12-25"), meeting("past", "2026-10-01"), meeting("undated", "")), "https://example.test", "/")
        mods = dict(re.findall(r"<loc>https://example\.test/([^<]*)</loc><lastmod>([^<]+)</lastmod>", xml))
        ElementTree.fromstring(xml)
        self.assertLessEqual(max(mods.values()), "2026-12-22")
        self.assertEqual(mods["meetings/future/"], "2026-12-22")
        self.assertEqual(mods["meetings/past/"], "2026-10-01")
        self.assertEqual(mods["meetings/undated/"], "2026-12-22")
        self.assertEqual((mods["themes/t/"], mods["themes/u/"]), ("2026-12-22", "2026-11-01"))
        self.assertIn("", mods)

    def test_feed_dates_are_not_in_the_future_and_keep_the_meeting_date_in_text(self) -> None:
        xml = exports.render_atom_feed(dataset(meeting("future", "2026-12-25"), meeting("past", "2026-10-01")), "https://example.test", "/")
        ns = {"a": "http://www.w3.org/2005/Atom"}
        entries = {e.find("a:id", ns).text.split("/")[-2]: e for e in ElementTree.fromstring(xml).findall("a:entry", ns)}
        for tag in ("updated", "published"):
            self.assertLessEqual(entries["future"].find(f"a:{tag}", ns).text, NOW)
        self.assertEqual(entries["past"].find("a:published", ns).text, "2026-10-01T00:00:00+09:00")
        self.assertIn("開催日: 2026-12-25", entries["future"].find("a:summary", ns).text)


if __name__ == "__main__":
    unittest.main()
