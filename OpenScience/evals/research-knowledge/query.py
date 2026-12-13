"""Search the offline knowledge index with BM25."""

import argparse
from collections import defaultdict
from heapq import nsmallest
from math import log1p
from pathlib import Path
import sys

from extract import TOOLS, json_line, strict_json
from index import INDEX_FILE, INDEX_VERSION, tokenize
from knowledge import KINDS


def query(index, question, *, tool=None, kind=None, since=None, limit=8):
    if index["version"] != INDEX_VERSION:
        raise ValueError("unsupported_index_version")
    documents = index["documents"]
    if not documents:
        raise ValueError("zero_index_documents")
    lengths = index["lengths"]
    mean_length = sum(lengths) / len(lengths) or 1
    scores = defaultdict(float)
    k1, b = 1.2, 0.75
    for term in sorted(set(tokenize(question))):
        matches = index["postings"].get(term, [])
        idf = log1p((len(documents) - len(matches) + 0.5) / (len(matches) + 0.5))
        for position, count in matches:
            doc = documents[position]
            if (tool is not None and tool not in doc["suggested_tools"]) or (kind is not None and doc["kind"] != kind):
                continue
            latest = doc["years"][1]
            if since is not None and (latest is None or latest < since):
                continue
            scale = k1 * (1 - b + b * lengths[position] / mean_length)
            scores[position] += idf * count * (k1 + 1) / (count + scale)
    selected = nsmallest(limit, scores, key=lambda i: (-scores[i], -documents[i]["support"], i))
    return {"status": "ok" if selected else "empty", "results": [documents[i] for i in selected]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("question")
    parser.add_argument("--tool", choices=TOOLS)
    parser.add_argument("--kind", choices=(*KINDS, "finding"))
    parser.add_argument("--since", type=int)
    parser.add_argument("--limit", type=int, default=8)
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("--limit must be positive")
    try:
        index = strict_json((args.index / INDEX_FILE).read_bytes())
        result = query(index, args.question, tool=args.tool, kind=args.kind, since=args.since, limit=args.limit)
    except (ValueError, OSError, KeyError, TypeError, IndexError, ZeroDivisionError) as error:
        reason = str(error)
        print(reason if reason in {"unsupported_index_version", "zero_index_documents"} else "invalid_index",
              file=sys.stderr)
        return 2
    print(json_line(result).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
