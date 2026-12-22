"""要約のスキーマに沿って、公開に使える値だけを取り出す。"""

import json
import os
import re
from pathlib import Path

_SCHEMA = json.loads(Path(__file__).with_name("enriched_schema.json").read_text(encoding="utf-8"))
_METADATA = {"id", "contentHash", "enrichedAt", "model", "backend", "curated", "primarySourceVerification"}
# UTF-8 にできない孤立サロゲートと、XML（feed.xml）に書けない制御文字
_UNSAFE = re.compile(r"[\ud800-\udfff\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
_TYPES = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}


def _blank(text) -> bool:
    return not _UNSAFE.sub("", text).strip()


def write_json(path, data) -> None:
    """途中で失敗しても元のファイルを壊さず、空のファイルも残さない。"""
    body = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    tmp = path.with_name(path.name + ".tmp")
    try:
        tmp.write_bytes(body)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def read_saved(path) -> dict | None:
    """保存済みの要約を読む。壊れていて読めなければ None。空のファイルは要約なしとして {}。"""
    try:
        text = path.read_text(encoding="utf-8")
        data = json.loads(text) if text.strip() else {}
    except (OSError, ValueError, RecursionError):
        return None
    return data if isinstance(data, dict) else None


def clean_enriched(data, sources, saved=False) -> tuple[dict | None, list[str]]:
    problems = []
    allowed = {
        "phase": sources["phases"],
        "themes": {t["slug"] for t in sources["themes"]},
        "departments": sources["departments"],
        "dept": sources["departments"],
    }

    def clean(value, schema, field):
        kind = schema["type"]
        if type(value) is not _TYPES[kind]:
            problems.append(f"{field}: invalid type")
            return None
        if kind == "string" and _UNSAFE.search(value):
            problems.append(f"{field}: invalid character")
            value = _UNSAFE.sub("", value)
        if kind == "array":
            result = []
            for item in value:
                if isinstance(item, str) and _blank(item):
                    problems.append(f"{field}: blank item")
                    continue
                entry = clean(item, schema["items"], field)
                if entry is not None:
                    result.append(entry)
            return result
        if kind == "object":
            props = schema["properties"]
            result = {}
            for key, item in value.items():
                if key in props:
                    entry = clean(item, props[key], key)
                    if entry is not None:
                        result[key] = entry
                elif saved and ((schema is _SCHEMA and key in _METADATA)
                                or (field in ("previous", "current") and key == "docDigest")):
                    result[key] = item
                else:
                    problems.append(f"{field}: unknown field")
            if field == "diffFromPrevious" and "evidence" in result:
                # 根拠は論点を番号で指す。捨てた論点の分だけ番号を振り直し、別の論点に付くのを防ぐ。
                points = value.get("points")
                kept = [i for i, p in enumerate(points) if type(p) is str and not _blank(p)] if type(points) is list else []
                renumber = {old: new for new, old in enumerate(kept)}
                result["evidence"] = [{**e, "pointIndex": renumber[e["pointIndex"]]}
                                      for e in result["evidence"] if e["pointIndex"] in renumber]
            for key in schema["required"]:
                if key in result:
                    continue
                if key not in value:
                    problems.append(f"{key}: missing")
                if field in ("evidence", "previous", "current"):
                    return None
                if key == "diffFromPrevious":
                    result[key] = {"hasDiff": False, "previousRef": "", "points": []}
                elif props[key]["type"] == "array":
                    result[key] = []
                elif key == "hasDiff":
                    result[key] = False
                else:
                    result[key] = ""
            return result
        if kind == "integer" and value < schema["minimum"]:
            problems.append(f"{field}: below minimum")
            return None
        if saved and field == "dept" and value == "":
            return value  # 保存前に空へ直した部署名。読み直すたびに不正と数えない。
        if field in allowed and value not in allowed[field]:
            problems.append(f"{field}: unknown value")
            return None
        return value

    result = clean(data, _SCHEMA, "response")
    if result is None:
        return None, problems
    for key in ("headline", "summary", "phase", "themes"):
        if not result[key] or (key == "headline" and not result[key].strip()):
            problems.append(f"{key}: empty")
            return None, problems
    return result, problems
