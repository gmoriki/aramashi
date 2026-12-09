#!/usr/bin/env python3
"""
文部科学省の高等教育関連「親一覧ページ（9系統）」を実測クロールし、
pipeline/sources.json の収録対象・開催待ち・理由付き除外リストと突き合わせる母集団監査チェッカー。

目的:
- 手動登録漏れや文科省の新設会議を「気づかないまま放置」する構造を断つ。
- 未分類（unclassified）の現役会議が1件でも見つかった場合、または開催待ち（pendingLaunch）
  会議に第1回が公開された場合、data/raw/universe_report.json に記録し health_check.py へ警告する。
"""

from __future__ import annotations

import gzip
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "pipeline" / "sources.json"
OUT_PATH = ROOT / "data" / "raw" / "universe_report.json"

USER_AGENT = "AramashiBot/1.0 (+https://aramashi.app/about/; info@gmoriki.com)"
REQUEST_INTERVAL_SEC = float(os.environ.get("UNIVERSE_REQUEST_INTERVAL_SEC", "0.7"))
JST = timezone(timedelta(hours=9))
_LAST_REQUEST_MONOTONIC: float | None = None


def pace_request() -> None:
    """直前のHTTPリクエストから最低 REQUEST_INTERVAL_SEC 秒の間隔を保証する。"""
    global _LAST_REQUEST_MONOTONIC
    now = time.monotonic()
    if _LAST_REQUEST_MONOTONIC is not None and REQUEST_INTERVAL_SEC > 0:
        elapsed = now - _LAST_REQUEST_MONOTONIC
        if elapsed < REQUEST_INTERVAL_SEC:
            time.sleep(REQUEST_INTERVAL_SEC - elapsed)
    _LAST_REQUEST_MONOTONIC = time.monotonic()


class LinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_a = False
        self.href = ""
        self.buf: list[str] = []
        self.links: list[tuple[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "a":
            d = dict(attrs)
            href = d.get("href")
            if href:
                self.in_a = True
                self.href = href.strip()
                self.buf = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self.in_a:
            txt = " ".join("".join(self.buf).split())
            if txt:
                self.links.append((txt, self.href))
            self.in_a = False

    def handle_data(self, data: str) -> None:
        if self.in_a:
            self.buf.append(data)


def _mark_request_done() -> None:
    global _LAST_REQUEST_MONOTONIC
    _LAST_REQUEST_MONOTONIC = time.monotonic()


def fetch_html(url: str, timeout: int = 20, retries: int = 3) -> str:
    last_exc: Exception | None = None
    for attempt in range(retries):
        try:
            pace_request()
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                    "Accept-Encoding": "gzip",
                    "Accept-Language": "ja,en;q=0.5",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    raw = resp.read()
                    if (resp.headers.get("Content-Encoding") or "").lower() == "gzip" or raw[:2] == b"\x1f\x8b":
                        raw = gzip.decompress(raw)
            finally:
                _mark_request_done()
            for enc in ("utf-8", "cp932", "euc-jp"):
                try:
                    return raw.decode(enc)
                except UnicodeDecodeError:
                    continue
            return raw.decode("utf-8", errors="replace")
        except Exception as exc:
            last_exc = exc
            if attempt + 1 < retries:
                time.sleep(0.8 * (attempt + 1))
    assert last_exc is not None
    raise last_exc


def dir_prefix_from_url(url_or_path: str) -> str:
    parsed = urllib.parse.urlparse(url_or_path)
    p = parsed.path or url_or_path
    # Strip trailing giji_list/index.htm* or index.htm*
    p = re.sub(r"/giji_list/index\.html?$", "/", p)
    p = re.sub(r"/index\.html?$", "/", p)
    if not p.endswith("/"):
        p = p.rsplit("/", 1)[0] + "/"
    return p


def scan_parent(parent: dict) -> dict:
    url = parent["url"]
    rx = re.compile(parent["childPathRegex"])
    try:
        html = fetch_html(url)
    except Exception as exc:
        return {"id": parent["id"], "name": parent["name"], "url": url, "error": str(exc), "children": []}

    parser = LinkParser()
    parser.feed(html)
    seen: set[str] = set()
    children: list[dict] = []
    for text, href in parser.links:
        if "warp.ndl.go.jp" in href:
            continue
        abs_u = urllib.parse.urljoin(url, href)
        path = urllib.parse.urlparse(abs_u).path
        if not rx.match(path):
            continue
        prefix = dir_prefix_from_url(path)
        if prefix in seen:
            continue
        seen.add(prefix)
        children.append({"name": text, "url": abs_u, "path": prefix})
    return {"id": parent["id"], "name": parent["name"], "url": url, "error": None, "children": children}


def check_pending_launched(item: dict) -> bool:
    base = "https://www.mext.go.jp" + item["path"]
    for suffix in ("giji_list/index.htm", "index.html", "index.htm"):
        try:
            body = fetch_html(base + suffix, timeout=12)
            if re.search(r"第\s*\d+\s*回", body) and re.search(r"(配付資料|配布資料|議事録|議事要旨|開催案内)", body):
                return True
        except Exception:
            continue
    return False


def check_reactivated_excluded(item: dict, min_year: int | None = None) -> bool:
    """終了・過去期として除外済みの会議体ページに、当年以降の開催実績が再出現していないか確認する。"""
    target_year = min_year or datetime.now(JST).year
    reiwa_min = target_year - 2018
    year_rx = re.compile(
        rf"(?:{target_year}|{target_year + 1})年|令和\s*(?:{reiwa_min}|{reiwa_min + 1})\s*年"
    )
    base = "https://www.mext.go.jp" + item["path"]
    for suffix in ("giji_list/index.htm", "index.html", "index.htm"):
        try:
            body = fetch_html(base + suffix, timeout=12)
            if year_rx.search(body) and re.search(r"(第\s*\d+\s*回|配付資料|配布資料|議事録|議事要旨)", body):
                return True
        except Exception:
            continue
    return False


def main() -> None:
    strict = "--strict" in sys.argv
    check_reactivated = "--check-reactivated" in sys.argv
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    monitor = sources.get("universeMonitor") or {}
    parent_indexes = monitor.get("parentIndexes") or []
    pending_list = monitor.get("pendingLaunch") or []
    excluded_list = monitor.get("excludedCouncils") or []

    tracked_prefixes: dict[str, str] = {}
    for c in sources.get("councils", []):
        extras = [
            (e.get("url") if isinstance(e, dict) else e)
            for e in (c.get("extraGijiListUrls") or [])
        ]
        for u in [c.get("indexUrl"), c.get("gijiListUrl"), *extras]:
            if u and "mext.go.jp" in u:
                tracked_prefixes[dir_prefix_from_url(u)] = c["id"]

    pending_by_path = {dir_prefix_from_url(p["path"]): p for p in pending_list}
    excluded_by_path = {dir_prefix_from_url(e["path"]): e for e in excluded_list}

    parent_results = [scan_parent(parent) for parent in parent_indexes]

    fetch_errors: list[dict] = []
    tracked_hits: list[dict] = []
    pending_hits: list[dict] = []
    excluded_hits: list[dict] = []
    unclassified: list[dict] = []
    seen_all_paths: set[str] = set()

    parent_child_counts: dict[str, int] = {}
    for res in parent_results:
        if res["error"]:
            fetch_errors.append({"parentId": res["id"], "url": res["url"], "error": res["error"]})
            continue
        parent_child_counts[res["id"]] = len(res["children"])
        for ch in res["children"]:
            prefix = ch["path"]
            if prefix in seen_all_paths:
                continue
            seen_all_paths.add(prefix)
            rec = {
                "parentId": res["id"],
                "parentName": res["name"],
                "path": prefix,
                "name": ch["name"],
                "url": ch["url"],
            }
            if prefix in tracked_prefixes:
                rec["councilId"] = tracked_prefixes[prefix]
                tracked_hits.append(rec)
            elif prefix in pending_by_path:
                rec["reason"] = pending_by_path[prefix].get("reason", "")
                pending_hits.append(rec)
            elif prefix in excluded_by_path:
                rec["category"] = excluded_by_path[prefix].get("category", "")
                rec["reason"] = excluded_by_path[prefix].get("reason", "")
                excluded_hits.append(rec)
            else:
                unclassified.append(rec)

    launched_pending: list[dict] = []
    for p in pending_list:
        if check_pending_launched(p):
            launched_pending.append(p)

    reactivated_excluded: list[dict] = []
    if check_reactivated:
        for e in excluded_list:
            if e.get("category") == "終了済み過去期・コロナ対応単年度":
                if check_reactivated_excluded(e):
                    reactivated_excluded.append(e)

    zero_child_parents = [
        {"parentId": pid, "childCount": cnt}
        for pid, cnt in parent_child_counts.items()
        if cnt == 0
    ]

    now_iso = datetime.now(JST).isoformat(timespec="seconds")
    report = {
        "checkedAt": now_iso,
        "parentCount": len(parent_indexes),
        "fetchErrors": fetch_errors,
        "parentChildCounts": parent_child_counts,
        "zeroChildParents": zero_child_parents,
        "counts": {
            "totalActiveChildren": len(seen_all_paths),
            "tracked": len(tracked_hits),
            "pending": len(pending_hits),
            "excluded": len(excluded_hits),
            "unclassified": len(unclassified),
            "launchedPending": len(launched_pending),
            "reactivatedExcluded": len(reactivated_excluded),
            "zeroChildParents": len(zero_child_parents),
        },
        "unclassified": unclassified,
        "launchedPending": launched_pending,
        "reactivatedExcluded": reactivated_excluded,
        "tracked": tracked_hits,
        "pending": pending_hits,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    c = report["counts"]
    print(
        f"[universe] parents={len(parent_indexes)} active={c['totalActiveChildren']} "
        f"tracked={c['tracked']} pending={c['pending']} excluded={c['excluded']} "
        f"unclassified={c['unclassified']} launchedPending={c['launchedPending']} "
        f"fetchErrors={len(fetch_errors)} -> {OUT_PATH}"
    )
    for u in unclassified:
        print(f"  [UNCLASSIFIED] [{u['parentId']}] {u['name']} ({u['url']})", file=sys.stderr)
    for lp in launched_pending:
        print(f"  [LAUNCHED] {lp['name']} ({lp['path']}) now has published sessions!", file=sys.stderr)
    for err in fetch_errors:
        print(f"  [FETCH-ERR] {err['parentId']}: {err['error']}", file=sys.stderr)

    if strict and (unclassified or launched_pending or fetch_errors):
        sys.exit(1)


if __name__ == "__main__":
    main()
