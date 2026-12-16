"""Version matching shared by offline checks and the public export."""
import re


def _digest(meta):
    if not isinstance(meta, dict) or meta.get("failed") or meta.get("versionMismatch"):
        return None
    short = meta.get("sha256")
    full = meta.get("sha256Full", short)
    if not isinstance(full, str) or not re.fullmatch("[a-f0-9]{16}(?:[a-f0-9]{48})?", full):
        return None
    if "sha256Full" in meta and (len(full) != 64 or short not in (full[:16], full)):
        return None
    return full


def collector_versions(raw):
    """Only active, compatible fingerprints. Never downgrade a disputed version."""
    versions = {}
    rejected = set()
    for meeting in raw.get("meetings") or []:
        active = {d.get("url") for d in meeting.get("documents") or [] if isinstance(d, dict)}
        http = meeting.get("httpMeta") or {}
        for source in ("pdfVersions", "pdfs"):
            for url, meta in (http.get(source) or {}).items():
                if not url or url not in active or meta is None:
                    continue
                key = (meeting["id"], url)
                digest = _digest(meta)
                prior = versions.get(key, "")
                if not digest or not (digest.startswith(prior) or prior.startswith(digest)):
                    rejected.add(key)
                elif len(digest) > len(prior):
                    versions[key] = digest
    return {key: value for key, value in versions.items() if key not in rejected}
