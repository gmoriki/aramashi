"""Publish only approved keyword sets whose meeting, URL and collector version still agree."""
from hashlib import sha256
import json
import subprocess

from pathlib import Path
from collector_versions import collector_versions

ROOT = Path(__file__).resolve().parents[1]

SNAPSHOT = ROOT / "data/council-keywords.json"
CHECKSUM = "1ab1e220421bf380ce0e6bec8420cdb27b485d45f9aa29b0a95a56dfe22a41ba"


def attach(items, dataset, versions):
    source = SNAPSHOT.read_bytes()
    if sha256(source).hexdigest() != CHECKSUM:
        raise ValueError("Unexpected council keyword snapshot")
    rows = json.loads(source)
    active = {(m["id"], d["url"]): d.get("title")
              for m in dataset["meetings"]
              if m["councilId"] in {"daigaku-bunkakai", "shidai-2040"} and m["date"] >= "2025-01-01"
              for d in m.get("documents") or []}
    documents = pages = 0
    for mid, url, digest, sets in rows:
        key = (mid, url)
        version = versions.get(key)
        if not active.get(key) or not version or not digest.startswith(version):
            continue
        documents += 1
        target = items.setdefault(mid, {}).setdefault("p", [])
        for page, terms in enumerate(sets, 1):
            if terms:
                target.append(dict(url=url, title=active[key], page=page, terms=terms, sha256=digest))
                pages += 1
    return dict(asOf="2026-12-17", documents=documents, totalDocuments=len(rows),
                pages=pages, totalPages=sum(len(row[3]) for row in rows),
                councils=["大学分科会", "私立大学の在り方検討会議"], since="2025-01-01")


def publish(directory, dataset, extra):
    versions = collector_versions(json.loads((ROOT / "data/raw/meetings_raw.json").read_bytes()))
    extra["coverage"] = attach(extra["items"], dataset, versions)
    extra["count"] = len(extra["items"])
    subprocess.run(["node", str(ROOT / "pipeline/build_page_shards.mjs"), "--publish", str(directory)],
                   input=json.dumps(extra, ensure_ascii=False).encode(), check=True)
