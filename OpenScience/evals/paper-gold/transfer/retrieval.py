"""Offline lexical retrieval over the frozen development readings for the transfer experiment.

This module is for the offline lab only. It has no network client, model, account,
router or production import. It reads one frozen learning-review directory, keeps only
the reader records whose source version, article identity, anchors and notices still
verify on the requested date, and ranks them for a prompt with Okapi BM25 over
character n-grams. See retrieval.md for the fault model and the removal test.

    index = load_index(Path(".../learning-review/scale"), "2026-12-13")
    index.search("Does the pooled result hold if the diagnostic definition changes?", limit=3)

Exceptions (IntegrityError) mean the whole snapshot is unusable. A record that fails
alone is excluded and listed in index.excluded with its reason. No eligible record
gives an index of size 0 whose search always returns [].
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import re
import sqlite3
import sys
import unicodedata
import zlib
from collections import Counter
from datetime import date
from pathlib import Path

# Digests of the two frozen listings, fixed before any transfer question was unblinded.
# archive.sha256 pins archive.db, readings.sha256 pins reviewed.json.
FROZEN_PINS = {
    "archive.sha256": "cc04628393a46c4a02c6a597f85353a223261b819694f03b90505959d4b222f2",
    "readings.sha256": "fe3916219e5d327bdbcf1b611e2b8a810f121800a64efaa162d364769f140cd9",
}
PINNED_FILES = {"archive.db": "archive.sha256", "reviewed.json": "readings.sha256"}
NOTICE_FILE = "updates.json"
FIELDS = ("question", "claim", "use", "boundary", "useRisk")
INDEXED = ("question", "claim", "use", "boundary")
# Fields that curate.py excluded when it computed a record's revision digest.
NOT_IN_REVISION = frozenset({"question", "evidence", "doi", "component", "initialVersion", "initialReview",
                             "revision", "revised", "review", "scope", "blind", "clinicalSignoff",
                             "additionalSourceCheck"})
K1, B = 1.2, 0.75            # Robertson/Lucene defaults, chosen before any query was seen.
MAX_PROMPT = 200_000
MAX_JSON = 8_000_000

_spec = importlib.util.spec_from_file_location("paper_gold_oa_evidence", Path(__file__).resolve().parent.parent / "oa_evidence.py")
oa_evidence = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(oa_evidence)
review_statement = oa_evidence.review_statement


class IntegrityError(ValueError):
    """Global fault: the snapshot as a whole cannot be trusted, so nothing is served."""


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _file_sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _read(directory, name, limit=MAX_JSON):
    path = directory / name
    if not path.is_file() or path.is_symlink():
        raise IntegrityError("missing:" + name)
    data = path.read_bytes()
    if len(data) > limit:
        raise IntegrityError("oversize:" + name)
    return data


def _json(data, name):
    try:
        return json.loads(data)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise IntegrityError("malformed:" + name) from None


def _listing(data, name):
    out = {}
    for line in data.decode("utf-8", "strict").splitlines():
        m = re.fullmatch(r"([0-9a-f]{64})  (\S+)", line)
        if not m:
            raise IntegrityError("malformed:" + name)
        out[m.group(2)] = m.group(1)
    return out


# --- tokenisation -------------------------------------------------------------------------
# CJK runs become overlapping character bigrams (Lucene's CJKAnalyzer scheme); a lone CJK
# character stays a unigram. Other letter/digit runs become the word plus the character
# trigrams of the word padded with boundary marks, which matches inflections without a
# language-specific stemmer or vocabulary.
_CJK = "぀-ヿ㐀-䶿一-鿿豈-﫿가-힯"
_RUNS = re.compile("([" + _CJK + "]+)|([^\\W_" + _CJK + "]+)")


def terms(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    out = []
    for cjk, word in _RUNS.findall(text):
        if cjk:
            out.extend(["c:" + cjk] if len(cjk) == 1 else ["c:" + cjk[i:i + 2] for i in range(len(cjk) - 1)])
        else:
            out.append("w:" + word)
            padded = "^" + word + "$"
            out.extend("g:" + padded[i:i + 3] for i in range(len(padded) - 2))
    return out


# --- verification -------------------------------------------------------------------------
def _nonempty(value):
    return isinstance(value, str) and value.strip() != ""


def _structural(rec):
    """Record-local reasons that need no archive. Returns a reason or None."""
    if rec.get("scope") != "development" or rec.get("blind") is not False or rec.get("eligibleForPromotion") is not False:
        return "scope"
    content = {k: v for k, v in rec.items() if k not in NOT_IN_REVISION}
    current = _sha(json.dumps(content, ensure_ascii=False, sort_keys=True).encode())
    if rec.get("revision") != current or (rec.get("revised") is True) != (rec.get("initialVersion") != current):
        return "reader-changed"
    review = rec.get("review")
    if not isinstance(review, dict) or review.get("id") != rec["id"]:
        return "review-pending"
    if review.get("verdict") != "supported":
        return "review-not-supported"
    if not all(_nonempty(rec.get(f)) for f in FIELDS[:4]) or not _nonempty(review.get("useRisk")):
        return "reader-empty"
    evidence = rec["evidence"]
    anchors = evidence.get("anchors")
    listed = rec.get("anchors")
    if (not isinstance(anchors, dict) or not anchors or not isinstance(listed, list)
            or any(not isinstance(a, dict) for a in listed)
            or {a.get("ref"): a.get("hash") for a in listed} != {r: str(h or "")[:12] for r, h in anchors.items()}
            or len(listed) != len(anchors)):
        return "anchor-list"
    return None


def _well_formed(rec):
    return (isinstance(rec, dict) and _nonempty(rec.get("id")) and _nonempty(rec.get("pmcid"))
            and isinstance(rec.get("evidence"), dict) and rec["evidence"].get("pmcid") == rec["pmcid"])


def _archive(path, pmcids):
    uri = path.resolve().as_uri() + "?mode=ro&immutable=1"
    docs, holds = {}, set()
    try:
        db = sqlite3.connect(uri, uri=True)
        try:
            for k in sorted(pmcids):
                if db.execute("select 1 from holds where pmcid=?", (k,)).fetchone():
                    holds.add(k)
                row = db.execute("select doi, sha, locators from docs where pmcid=?", (k,)).fetchone()
                if row:
                    loc = json.loads(zlib.decompress(row[2], bufsize=1 << 20))
                    docs[k] = {"doi": row[0], "sha256": row[1], "pointers": loc["pointers"]}
        finally:
            db.close()
    except (sqlite3.Error, zlib.error, ValueError, KeyError, TypeError):
        raise IntegrityError("malformed:archive.db") from None
    return docs, holds


def _notices(raw):
    if not isinstance(raw, dict):
        raise IntegrityError("malformed:" + NOTICE_FILE)
    for k, v in raw.items():
        if not isinstance(v, dict) or not _nonempty(v.get("status")) or not _nonempty(v.get("checked")):
            raise IntegrityError("malformed:" + NOTICE_FILE)
        try:
            date.fromisoformat(v["checked"])
        except ValueError:
            raise IntegrityError("malformed:" + NOTICE_FILE) from None
    return raw


class DevelopmentCaseIndex:
    """Immutable after construction. search() never reads the disk."""

    def __init__(self, records, excluded, provenance):
        self._records = records
        self.excluded = dict(excluded)
        self.provenance = dict(provenance)
        self.size = len(records)
        self.status = "ready" if records else "empty"
        self._docs = [Counter(t for f in INDEXED for t in terms(r[f])) for r in records]
        self._len = [sum(d.values()) for d in self._docs]
        self._avg = (sum(self._len) / len(self._len)) if self._len else 0.0
        df = Counter(t for d in self._docs for t in d)
        n = len(records)
        # Classic Robertson-Sparck Jones weight, floored at 0: a term in half or more of the
        # cases cannot distinguish them and contributes nothing.
        self._idf = {t: max(0.0, math.log((n - c + 0.5) / (c + 0.5))) for t, c in df.items()}

    def search(self, prompt, limit=3):
        if not isinstance(prompt, str):
            raise TypeError("prompt must be a string")
        if type(limit) is not int or limit < 0:
            raise ValueError("limit must be a non-negative integer")
        if len(prompt) > MAX_PROMPT:
            raise ValueError("prompt too long")
        if not self._avg or limit == 0:
            return []
        query = sorted(set(terms(prompt)))  # Stable accumulation order across hash seeds.
        scored = []
        for i, doc in enumerate(self._docs):
            s = 0.0
            norm = K1 * (1 - B + B * self._len[i] / self._avg)
            for t in query:
                tf = doc.get(t)
                if tf:
                    s += self._idf[t] * tf * (K1 + 1) / (tf + norm)
            if s > 0:
                scored.append((-s, self._records[i]["id"], i))
        scored.sort()
        out = []
        for neg, _, i in scored[:limit]:
            r = self._records[i]
            out.append({"id": r["id"], "pmcid": r["pmcid"], "score": round(-neg, 6),
                        **{f: r[f] for f in FIELDS}})
        return out


def load_index(directory, as_of, *, pins=None):
    """Verify the frozen snapshot and build the index for one as-of date (YYYY-MM-DD).

    pins overrides FROZEN_PINS only for synthetic fixtures in tests.
    """
    directory = Path(directory)
    as_of_day = date.fromisoformat(as_of)  # ValueError on a malformed date: caller error.
    pins = FROZEN_PINS if pins is None else pins
    listings = {}
    for name, expected in pins.items():
        data = _read(directory, name, 64_000)
        if _sha(data) != expected:
            raise IntegrityError("pin:" + name)
        listings[name] = _listing(data, name)
    verified = {}
    for name, listing in PINNED_FILES.items():
        expected = listings.get(listing, {}).get(name)
        if expected is None:
            raise IntegrityError("unlisted:" + name)
        path = directory / name
        if not path.is_file() or path.is_symlink():
            raise IntegrityError("missing:" + name)
        if name == "reviewed.json":
            data = _read(directory, name)
            if _sha(data) != expected:
                raise IntegrityError("changed:" + name)
            verified[name] = data
        elif _file_sha(path) != expected:
            raise IntegrityError("changed:" + name)
    reviewed = _json(verified["reviewed.json"], "reviewed.json")
    if (not isinstance(reviewed, dict) or not isinstance(reviewed.get("records"), list)
            or reviewed.get("eligibleForPromotion") is not False or reviewed.get("claims") != []
            or reviewed.get("blind") is not False):
        raise IntegrityError("scope:reviewed.json")
    notice_bytes = _read(directory, NOTICE_FILE)
    notices = _notices(_json(notice_bytes, NOTICE_FILE))

    records = reviewed["records"]
    ids = [r.get("id") if isinstance(r, dict) else None for r in records]
    if len(set(ids)) != len(ids):
        raise IntegrityError("duplicate-id:reviewed.json")
    docs, holds = _archive(directory / "archive.db",
                           {r["pmcid"] for r in records if _well_formed(r)})

    sources = {}
    for k, note in notices.items():
        sources[k] = {"notice": note["status"], "checked": note["checked"]}
        if k in docs and k not in holds:
            sources[k].update(sha256=docs[k]["sha256"], pointers=docs[k]["pointers"])

    kept, excluded = [], {}
    for pos, rec in enumerate(records):
        if not _well_formed(rec):
            excluded[str(ids[pos]) if ids[pos] is not None else "#" + str(pos)] = "malformed"
            continue
        k = rec["pmcid"]
        statement = {"evidence": [rec["evidence"]]}
        try:
            state = review_statement(sources, statement, as_of_day.isoformat())
        except (AttributeError, TypeError, ValueError, KeyError):
            state = "unverified"
        reason = None
        if state == "withdrawn":
            reason = "withdrawn"              # A retraction outranks every other finding.
        if reason is None:
            reason = _structural(rec)
        if reason is None:
            if k not in docs:
                reason = "archive-missing"
            elif k in holds:
                reason = "held"
            elif k not in notices:
                reason = "notice-unchecked"
            elif (str(docs[k]["doi"] or "").casefold() != str(rec.get("doi") or "").casefold()
                  or str(notices[k].get("doi") or rec.get("doi") or "").casefold() != str(rec.get("doi") or "").casefold()):
                reason = "article-identity"
            elif state != "located":
                reason = state                # review | stale | revised | unverified | missing
        if reason is None:
            extra = rec.get("additionalSourceCheck") or {}
            pointers = docs[k]["pointers"]
            if any(pointers.get(ref, [None, None, None])[2] != h for ref, h in extra.items()):
                reason = "unverified"
        if reason:
            excluded[rec["id"]] = reason
            continue
        kept.append({"id": rec["id"], "pmcid": k, "question": rec["question"], "claim": rec["claim"],
                     "use": rec["use"], "boundary": rec["boundary"], "useRisk": rec["review"]["useRisk"]})
    provenance = {
        "asOf": as_of_day.isoformat(),
        "pins": dict(pins),
        "archiveSha256": listings[PINNED_FILES["archive.db"]]["archive.db"],
        "reviewedSha256": listings[PINNED_FILES["reviewed.json"]]["reviewed.json"],
        "noticesSha256": _sha(notice_bytes),
        "records": len(records),
        "modelReviewOnly": reviewed.get("modelReviewOnly") is not False,
        "eligibleForPromotion": False,
    }
    return DevelopmentCaseIndex(kept, excluded, provenance)


def main(argv):
    if len(argv) not in (2, 3):
        print("usage: retrieval.py DIRECTORY AS_OF [PROMPT]", file=sys.stderr)
        return 2
    index = load_index(Path(argv[0]), argv[1])
    out = {"status": index.status, "size": index.size, "excluded": Counter(index.excluded.values()),
           "provenance": index.provenance}
    if len(argv) == 3:
        out["hits"] = [{"id": h["id"], "score": h["score"]} for h in index.search(argv[2])]
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
