import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parent))
from council_keywords import SNAPSHOT, attach
from collector_versions import collector_versions


class CouncilKeywords(unittest.TestCase):
    def test_snapshot(self):
        rows = json.loads(SNAPSHOT.read_bytes())
        self.assertEqual(len({(m,u) for m,u,_,_ in rows}), 215)
        self.assertEqual(sum(len(sets) for *_,sets in rows), 4244)
        self.assertEqual(sum(bool(s) for *_,sets in rows for s in sets), 4141)
        for mid,url,digest,sets in rows:
            self.assertRegex(url, r"^https://www\.mext\.go\.jp/content/[\w.-]+\.pdf$")
            self.assertRegex(digest, "^[a-f0-9]{64}$")
            for terms in sets:
                self.assertEqual(terms, sorted(set(terms)))
                self.assertLessEqual(len(terms), 32)
                for term in terms:
                    self.assertRegex(term, r"^[一-鿿々〇ァ-ヺーa-zA-Z0-9]{2,16}$")

    def test_collector_versions(self):
        mid,url,digest,_ = json.loads(SNAPSHOT.read_bytes())[0]
        key = (mid,url)
        short = dict(sha256=digest[:16])
        full = dict(**short, sha256Full=digest)
        http = dict(pdfVersions={url:full}, pdfs={url:short})
        meeting = dict(id=mid, documents=[dict(url=url)], httpMeta=http)
        raw = dict(meetings=[meeting])
        self.assertEqual(collector_versions(raw), {key:digest})
        for bad in (dict(sha256="0"*16), dict(**short, failed=True),
                    dict(**short, versionMismatch=True), dict(**short, sha256Full="0"*64)):
            http["pdfs"][url] = bad
            self.assertEqual(collector_versions(raw), {})
        http["pdfs"].clear()
        self.assertEqual(collector_versions(raw), {key:digest})
        meeting["documents"].clear()
        self.assertEqual(collector_versions(raw), {})

    def test_filter_versions(self):
        mid,url,digest,sets = json.loads(SNAPSHOT.read_bytes())[0]
        docs = [dict(url=url,title="資料")]
        data = dict(meetings=[dict(id=mid,councilId="daigaku-bunkakai",date="2025-01-01",documents=docs)])
        for version in (digest, digest[:16]):
            items = {}
            self.assertEqual(attach(items,data,{(mid,url):version})["documents"], 1)
            self.assertEqual([row["page"] for row in items[mid]["p"]],
                             [n for n,terms in enumerate(sets,1) if terms])
        for versions in ({}, {(mid,url):"0"*64}, {("other",url):digest}):
            items = {}
            self.assertEqual(attach(items,data,versions)["pages"],0)
            self.assertFalse(items)
        docs.clear()
        self.assertEqual(attach({},data,{(mid,url):digest})["documents"],0)
