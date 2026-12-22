"""同じ会議の資料名から一意に決まる documentNotes の URL を補う。"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

DATA = Path(__file__).resolve().parent.parent / "data"
ARCHIVES = ("cabinet_archive.json", "diet_archive.json", "warp_archive.json", "historical_archive.json")
BRACKETS = str.maketrans({**dict.fromkeys("【〔［[「『〈《〖{", "("),
                          **dict.fromkeys("】〕］]」』〉》〗}", ")"), "〜": "~", "−": "-"})
LABEL = re.compile(r"(参考資料|資料) *([0-9]+(?:-[0-9]+)?)")
FILE_LABEL = re.compile(r"(参考)?([0-9]+)_")


def _squash(text):
    return "".join(text.split())


def _parts(title):
    if not isinstance(title, str):
        return "", None, ""
    # 番号と本文の区切り（「資料5 2040年…」）を失わないよう、空白はラベルを読んだ後に除く
    text = " ".join("".join(
        "-" if unicodedata.category(c) == "Pd" else c
        for c in unicodedata.normalize("NFKC", title).translate(BRACKETS)
        if unicodedata.category(c) != "Cf"
    ).split()).removeprefix("(差替)").lstrip()
    full = _squash(text)
    match = FILE_LABEL.match(text)
    if match:
        kind = "参考資料" if match[1] else "資料"
        body = text[match.end():]
    else:
        wrapped = text.startswith("(")
        match = LABEL.match(text, int(wrapped))
        if not match:
            return full, None, full
        kind = match[1]
        body = text[match.end():]
        if wrapped:
            if not body.startswith(")"):
                return full, None, full
            body = body[1:]
        elif re.match(r" ?[・、,~/.-] ?[0-9]", body):
            return full, None, full
    number = tuple(n.lstrip("0") or "0" for n in match[2].split("-"))
    return full, (kind, number), _squash(body)


def is_http_url(value):
    if not isinstance(value, str) or any(c.isspace() for c in value):
        return False
    try:
        parsed = urlsplit(value)
        return parsed.scheme in ("http", "https") and bool(parsed.hostname)
    except ValueError:
        return False


def _documents(documents):
    if isinstance(documents, list):
        for doc in documents:
            if isinstance(doc, dict) and is_http_url(doc.get("url")):
                yield doc


def resolve_note_url(title, documents):
    full, label, body = _parts(title)
    candidates = list(_documents(documents))
    if not candidates:
        return "", "no_documents"
    exact, one_sided, conflicting = set(), set(), set()
    for doc in candidates:
        other, other_label, other_body = _parts(doc.get("title"))
        if not body or not other_body or (full != other and body != other_body):
            continue
        if full == other or label == other_label:
            exact.add(doc["url"])
        elif label and other_label:
            conflicting.add(doc["url"])
        else:
            one_sided.add(doc["url"])
    # 片方にしか番号が無い時は、同じ本文の資料が番号違いも含めて他に無い場合だけ採用する
    urls = exact or (one_sided | conflicting if one_sided else set())
    if len(urls) > 1:
        return "", "ambiguous"
    if urls:
        return urls.pop(), ""
    return "", "number_conflict" if conflicting else "no_match"


def fill_document_note_urls(enriched, documents, drop_foreign=False):
    report = {"filled": 0, "unresolved": [], "foreign": []}
    notes = enriched.get("documentNotes") if isinstance(enriched, dict) else None
    if not isinstance(notes, list) or not notes:
        return report
    known = {doc["url"] for doc in _documents(documents)}
    for note in notes:
        if not isinstance(note, dict):
            continue
        title = note.get("title")
        url = note.get("url")
        if is_http_url(url):
            if url in known:
                continue
            report["foreign"].append({"title": title, "url": url})
            if not drop_foreign:
                continue
        replacement, reason = resolve_note_url(title, documents)
        if replacement:
            note["url"] = replacement
            report["filled"] += 1
        else:
            report["unresolved"].append({"title": title, "reason": reason})
            if drop_foreign:
                note["url"] = ""
    return report


def _read(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("expected JSON object")
        return data
    except (OSError, ValueError, RecursionError) as exc:
        print(f"warning: {path}: {exc}", file=sys.stderr)
        return {}


def load_meetings(raw_dir, primary="meetings_raw.json"):
    by_id = {}
    for name in (primary, *ARCHIVES):
        path = Path(raw_dir) / name
        if not path.is_file():
            continue
        meetings = _read(path).get("meetings")
        if isinstance(meetings, list):
            for meeting in meetings:
                if isinstance(meeting, dict) and isinstance(meeting.get("id"), str):
                    by_id.setdefault(meeting["id"], meeting)
    return by_id


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enriched-dir", type=Path, default=DATA / "enriched")
    parser.add_argument("--raw-dir", type=Path, default=DATA / "raw")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    meetings = load_meetings(args.raw_dir)
    filled = unresolved = foreign = 0
    for path in sorted(args.enriched_dir.glob("*.json")):
        data = _read(path)
        report = fill_document_note_urls(data, meetings.get(path.stem, {}).get("documents"))
        for item in report["unresolved"]:
            print(path.stem, item["title"], item["reason"], sep="\t")
            unresolved += 1
        for item in report["foreign"]:
            print(path.stem, item["title"], "foreign", item["url"], sep="\t")
            foreign += 1
        filled += report["filled"]
        if report["filled"] and not args.check:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"filled={filled} unresolved={unresolved} foreign={foreign}")
    return int(args.check and filled > 0)


if __name__ == "__main__":
    sys.exit(main())
