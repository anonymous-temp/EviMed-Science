"""Independent labels measure coverage and retrieval separately on development data."""
from __future__ import annotations

from collections import Counter
import json
from hashlib import sha256
from pathlib import Path

from retrieval import DevelopmentCaseIndex, FIELDS, IntegrityError, MAX_JSON, load_index


def require(ok, code):
    if not ok:
        raise IntegrityError(code)


def keyed(rows):
    require(isinstance(rows, list), "expected-list")
    out = {}
    for row in rows:
        require(isinstance(row, dict), "invalid-row")
        key = row.get("id")
        require(isinstance(key, str) and key.strip() and key not in out, "invalid-or-duplicate-id")
        out[key] = row
    return out


class SearchView:
    """Expand only the searchable text. Never deliver a model paraphrase.

    The input index owns every source exclusion. The fixed reviewed snapshot and
    the revision of each entry bind alternate text to its exact development record.
    """
    def __init__(self, index, reviewed, expansions, expansion_sha):
        require(len(reviewed) <= MAX_JSON and sha256(reviewed).hexdigest() == index.provenance["reviewedSha256"],
                "reviewed-drift")
        require(len(expansions) <= MAX_JSON and sha256(expansions).hexdigest() == expansion_sha, "expansion-drift")
        source = keyed(json.loads(reviewed)["records"])
        self.source = keyed(index._records)
        additions = keyed(json.loads(expansions))
        require(set(additions) == set(source) == set(self.source) | set(index.excluded), "roster-mismatch")
        documents = []
        for key, entry in additions.items():
            fields = ("question", "applicability", "boundary")
            require(set(entry) == {"id", "revision", *fields} and entry["revision"] == source[key]["revision"],
                    "wrong-revision-or-fields")
            require(all(isinstance(entry[f], str) and entry[f].strip() and len(entry[f]) <= 2000 for f in fields),
                    "invalid-expansion")
            if key in self.source:
                row = self.source[key]
                query = " ".join([row["question"]] + [entry[f] for f in fields])
                documents.append({**row, "question": query})
        self.excluded = dict(index.excluded)
        self.provenance = dict(index.provenance, searchOnlySha256=expansion_sha)
        self.ranker = DevelopmentCaseIndex(documents, index.excluded, self.provenance)

    def search(self, prompt, limit=3):
        return [{**hit, **{f: self.source[hit["id"]][f] for f in FIELDS}}
                for hit in self.ranker.search(prompt, limit)]


def measure(index, prompts, labels, universe, *, body_only):
    questions, judgments = keyed(prompts), keyed(labels)
    require(questions and set(questions) == set(judgments), "empty-or-unpaired-queries")
    result, frequency = [], Counter()
    for key, q in questions.items():
        require(set(q) == {"id", "prompt"} and isinstance(q["prompt"], str), "not-query-only")
        parts = q["prompt"].rsplit("\n\n", 1)
        require(not body_only or (len(parts) == 2 and parts[-1].strip()), "missing-format-separator")
        text = parts[0] if body_only else q["prompt"]
        require(text.strip(), "empty-query")
        hits = [h["id"] for h in index.search(text, limit=2)]
        require(set(hits) <= universe and len(set(hits)) == len(hits) <= 2, "invalid-hit")
        frequency.update(hits)
        j = judgments[key]
        for field in ("strict", "adjacent"):
            require(isinstance(j.get(field), list) and all(isinstance(v, str) for v in j[field])
                    and len(j[field]) == len(set(j[field])), "invalid-labels")
        direct, adjacent = set(j["strict"]), set(j["adjacent"])
        require(not direct & adjacent and direct | adjacent <= universe, "invalid-labels")
        excluded = direct.intersection(index.excluded)
        require(not excluded.intersection(hits), "excluded-hit")
        result.append(dict(id=key, hits=hits, labelled=bool(direct), excludedStrict=sorted(excluded),
                           covered=bool(direct - excluded), direct=bool(direct.intersection(hits)),
                           adjacent=bool(adjacent.intersection(hits)), unrelated=len(set(hits) - direct - adjacent)))
    n = sum(row["covered"] for row in result)
    correct = sum(row["direct"] for row in result)
    count = sum(frequency.values())
    return dict(questions=len(result), covered=n, direct=correct, strictHitRate=correct / n if n else None,
                unavailable=sum(r["labelled"] and not r["covered"] for r in result),
                noDirectSource=sum(not r["labelled"] for r in result),
                adjacentOnly=sum(r["adjacent"] and not r["direct"] for r in result),
                noHit=sum(not r["hits"] for r in result), suggestions=count,
                unrelated=sum(row["unrelated"] for row in result),
                mostFrequentThree=sum(num for _, num in frequency.most_common(3)),
                unique=len(frequency), rows=result)


def compare(directory, as_of, expansions, expansion_sha, queries, labels, *, pins=None):
    base = load_index(directory, as_of, pins=pins)
    view = SearchView(base, (Path(directory) / "reviewed.json").read_bytes(), expansions, expansion_sha)
    ids = set(view.source) | set(base.excluded)
    runs = {name + ("Body" if body else "Full"): measure(index, queries, labels, ids, body_only=body)
            for name, index in (("original", base), ("expanded", view)) for body in (True, False)}
    return dict(schema="reading-retrieval-review/1", provenance=view.provenance, eligible=base.size,
                status=base.status, excluded=base.excluded, views=runs, claims=[], promotionEligible=False)
