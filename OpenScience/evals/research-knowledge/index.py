"""Build a self-contained lexical index for knowledge objects and card findings."""

import argparse
from collections import Counter, defaultdict
from pathlib import Path
import re
import sys
import unicodedata

from extract import json_line, read_rows
from knowledge import evidence, records, replace_lines

INDEX_FILE = "index.json"
INDEX_VERSION = 1
# Unified and compatibility ideographs, including supplementary CJK blocks.
HAN = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af"
TOKEN_RUN = re.compile(rf"([{HAN}]+)|(?:(?![{HAN}])[^\W_])+")


def tokenize(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    for match in TOKEN_RUN.finditer(text):
        word = match[0]
        if match[1] and len(word) > 1:
            yield from (word[index:index + 2] for index in range(len(word) - 1))
        else:
            yield word


def searchable_objects(path):
    for obj in read_rows(path):
        title = obj["name"]
        variants = list(obj.get("variants", []))
        if obj["kind"] == "method":
            details = [entry["text"] for field in ("purposes", "conditions") for entry in obj[field]]
        elif obj["kind"] == "problem":
            details = [entry.get("summary", entry["text"]) for entry in obj["statements"]]
            variants.extend(raw for entry in obj["statements"] for raw in entry["variants"])
        else:
            details = []
        statement = " ".join(filter(None, [obj.get("summary"), *details])) or title
        yield obj, title, statement, variants


def searchable_findings(cards):
    for row in cards:
        card = row["card"]
        tools = sorted(entry["tool"] for entry in card["tools"]) or [None]
        for item in card["findings"]:
            source = evidence(row, item)
            for tool in tools:
                doc = dict(kind="finding", tool=tool, support=int(bool(row["family"])),
                           years=[source["year"], source["year"]], topics=card["topics"],
                           evidence=[source])
                yield doc, item["statement"], item["statement"], ()


def build_index(cards, objects, out):
    rows = records(cards)
    if not objects.is_file():
        raise ValueError("missing_objects")
    postings = defaultdict(list)
    documents = []
    lengths = []
    for stream in (searchable_objects(objects), searchable_findings(rows)):
        for source, title, statement, variants in stream:
            sources = [{key: item[key] for key in ("pmcid", "quote", "journal", "year")}
                       for item in source["evidence"]]
            texts = {title, statement, *variants, *source["topics"]}
            texts.update(item["quote"] for item in sources)
            texts.update(item["pmcid"] for item in sources)
            counts = Counter(token for text in texts for token in tokenize(text))
            position = len(documents)
            for term, count in counts.items():
                postings[term].append([position, count])
            lengths.append(sum(counts.values()))
            documents.append(dict(kind=source["kind"], tool=source["tool"], title=title,
                                  statement=statement, support=source["support"],
                                  years=source["years"], evidence=sources))
    if not documents:
        raise ValueError("zero_index_documents")
    index = dict(version=INDEX_VERSION, documents=documents, lengths=lengths,
                 postings=dict(sorted(postings.items())))
    replace_lines(out / INDEX_FILE, [index])
    return {"cards": len(rows), "documents": len(documents), "terms": len(postings)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cards", type=Path, required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = build_index(args.cards, args.objects, args.out)
    except (ValueError, OSError, KeyError, TypeError) as error:
        reason = str(error)
        print(reason if reason in {"zero_cards", "zero_index_documents", "missing_objects"} else "invalid_index_input",
              file=sys.stderr)
        return 2
    print(json_line(result).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
