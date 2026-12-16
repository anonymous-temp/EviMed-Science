# Development-case retrieval (`transfer/retrieval.py`)

An offline lab retriever over the 40 frozen development readings in
`outputs/research-review-20261212/learning-review/scale/`. For a prompt it returns up to `limit` reviewed cases whose
source article, version, anchors and notices still verify on a given date. The integrator can paste the English reader
fields into an experimental context. It is not part of the product, it is not a router and it is not a classifier. It has no
network, model, account, subprocess or production import, and it uses only the Python standard library.

```python
from retrieval import load_index
index = load_index(Path(".../learning-review/scale"), "2026-12-13")
index.size, index.status, index.excluded, index.provenance       # 40, "ready", {}, {digests, asOf, ...}
index.search(prompt, limit=3)   # [{id, pmcid, score, question, claim, use, boundary, useRisk}], every text field non-empty
```

```bash
# from OpenScience
python3 -I -B evals/paper-gold/transfer/retrieval.py DIR YYYY-MM-DD ["prompt"]     # summary and hit ids
python3 -B -m unittest discover -s evals/paper-gold/transfer -p 'test_retrieval.py'
```

## Trust chain

| Input | How it is trusted |
| --- | --- |
| `archive.sha256`, `readings.sha256` | Their sha256 values are constants in `FROZEN_PINS`, fixed on 2026-12-13 before any transfer question was unblinded. Rewriting a listing cannot launder a changed file. |
| `archive.db` | Must match its line in `archive.sha256`. It supplies each article's DOI, body sha256 and paragraph/table locators (`pointers[ref] = [start, end, sha256, section]`) and the `holds` table. It is opened read-only. |
| `reviewed.json` | Must match its line in `readings.sha256`. The bytes that were hashed are the bytes that are parsed. |
| `updates.json` | The notice feed (retraction, correction and other Crossref updates) and its check dates. It is deliberately not pinned, because it must be refreshable. Its digest is reported as `provenance.noticesSha256`, which the ledger should record. |

Each record then goes through `oa_evidence.review_statement` (the same function `controls.py` used, loaded from its file) with
`sources[pmcid] = {notice, checked, sha256, pointers}`, plus the checks that `review_statement` does not make. These are the
reader revision digest recomputed exactly as `curate.py` computed it, a review that belongs to the current revision with
verdict `supported`, non-empty reader fields, the record's 12-character anchor list equal to the full pinned hashes, article
presence, holds, DOI identity and `additionalSourceCheck`.

"Semantic support" here means the recorded review verdict. The snapshot says `modelReviewOnly: true` and
`clinicalSignoff: false`, and `provenance.modelReviewOnly` passes that on. The retriever does not re-judge meaning.

## Retrieval

Only the prompt text is read. The query is never classified, routed or mapped to a category. Each case is indexed from
`question + claim + use + boundary`. Identifiers and `useRisk` are not indexed.

- Text is normalised with NFKC and casefolded.
- A CJK run becomes overlapping character bigrams, which is the scheme of Lucene's CJKAnalyzer. A single CJK character
  remains a unigram.
- Any other letter or digit run becomes the word plus the character trigrams of `^word$`, so inflections and spellings
  (`randomisation`/`randomization`, `trial`/`trials`) meet without a stemmer, stop list or vocabulary.
- Okapi BM25 uses `k1 = 1.2` and `b = 0.75`, the textbook defaults, chosen before any query was seen. IDF is the
  classic Robertson-Sparck Jones weight `log((N - df + 0.5) / (df + 0.5))`, floored at 0. A term in half or more of the
  cases cannot tell them apart and carries no weight. On the real snapshot 159 of 3,891 terms are at zero.
- Results have `score > 0` and are ordered by score, then id. Search is deterministic and never reads the disk.

There is no relevance threshold. Any prompt that shares a discriminating n-gram gets its top `limit` neighbours, even if
it is unrelated. For example, `hello` reaches a case through the trigram `llo` of `follow`. Choosing a threshold would mean
tuning on questions. Judge relevance after unblinding by adjudication, or use the S arm (an excerpt moved to another item)
to separate relevance from extra context. Retrieval is lexical only. A Chinese prompt finds the Chinese `question` field,
and an English prompt finds the English claim, use and boundary fields. A paraphrase in the other language without shared
terms is not found.

## Fault model

### Global fault: `IntegrityError`, nothing served

Raised when the set as a whole cannot be trusted. Serving whatever survived would quietly change the intervention between
arms. The exception message is the code.

| Code | Cause |
| --- | --- |
| `pin:<listing>` | A listing's bytes differ from `FROZEN_PINS`. |
| `changed:<file>` | `archive.db` or `reviewed.json` differs from its listing. |
| `missing:<file>`, `unlisted:<file>`, `oversize:<file>` | A required file is absent, is a symlink, is not listed or is too large. |
| `malformed:<file>` | Listing, JSON, notice schema, notice dates or the SQLite/locator blobs cannot be read. |
| `scope:reviewed.json` | The snapshot is promotion-eligible, blind or carries claims. |
| `duplicate-id:reviewed.json` | Two records share an id. |

A malformed `as_of` is a caller error (`ValueError`), not a fault of the data.

### Local fault: one record excluded, `index.excluded[id] = reason`

Every other record is still served. A reason is never a pass.

| Reason | Meaning | What brings the case back |
| --- | --- | --- |
| `withdrawn` | A notice says the cited article is retracted. It outranks every other reason. | Nothing within this snapshot. A new reading of other evidence is needed. |
| `review` | Any other notice status, such as a correction, expression of concern or update. | Re-reading against the corrected article, then a new snapshot. |
| `stale` | The notice check is 30 days old or older, or is dated after `as_of`. | A fresh notice check. |
| `revised` | The archive holds different article bytes than the evidence pinned, meaning a **new article version**. The claim may still hold, but its anchors refer to the old text. | Re-locating, re-reviewing and re-pinning. |
| `unverified` | A pinned anchor is missing from the archive or its text hash differs, or `additionalSourceCheck` fails. | Re-locating. |
| `anchor-list` | The record's listed anchors and the evidence pins disagree. | Fixing the record and pinning a new snapshot. |
| `reader-changed` | The reader text no longer matches its revision digest, or the `revised` flag contradicts the digest, as when a reader edit silently reuses the first review. | A new revision with `revised: true` and its own review. |
| `review-pending`, `review-not-supported` | There is no review for the current revision, or its verdict is not `supported`. | A supported review of that revision. |
| `reader-empty` | `question`, `claim`, `use`, `boundary` or `useRisk` is empty. | Completing the reading. |
| `archive-missing`, `held`, `notice-unchecked`, `article-identity` | The article is absent from the archive or held there, has no notice check, or its DOI disagrees. | Resolving the article. |
| `scope`, `malformed` | The record is blind or promotion-eligible, or its structure is broken. | Fixing the record. |

**Withdrawal or new revision.** A withdrawal concerns the article's standing. It comes from the notice feed and removes
every case that cites the article, whatever the state of the text. A new revision concerns the bytes. There are two kinds.
A new *article* version (`revised`) means the source text changed under a frozen reading. A new *reader* revision is an
edited reading. It is legitimate only with a fresh digest, `revised: true` and a supported second review, and the 10
revised records in the snapshot meet that. Otherwise it is excluded as `reader-changed` or `review-pending`.

### Empty: `status == "empty"`, `size == 0`, `search()` returns `[]`

This happens when the snapshot has no records or every record is excluded. For example, the whole snapshot is `stale`
from 2027-01-12 because all 21 notice checks are dated 2026-12-13. Report an empty index as "no case delivered". It is not
a negative result and it is not a pass. `index.excluded` says why.

## Measured on 2026-12-13

- The real snapshot verifies 40 of 40 cases as of 2026-12-13 and 0 of 40 as of 2027-01-12 (all `stale`). Each record's
  own Chinese question ranks itself first in 40 of 40 cases, and each English claim also ranks itself first in 40 of 40.
  This is a sanity control on the frozen development text. It says nothing about transfer to unseen questions.
- `test_retrieval.py` has 46 tests. They cover a synthetic positive control, Chinese and English hits, counterexamples
  (no shared term, IDF floor, identifiers not indexed), retraction and correction, 17 single-change mutations, 9 global
  faults, zero samples, isolation and three real-snapshot checks. Hand mutants were caught: removing the IDF floor, the
  retraction precedence, the holds check, the `score > 0` filter and the revised-flag check each failed the suite.
- A load takes about 0.2 s and about 22 MB RSS, mostly for hashing the 111 MB archive.
- Freeze: the author did not read `transfer/scenarios/`, any transfer question or any run output. A change to the
  tokeniser, parameters or pins after unblinding is a new retriever version and must be recorded as such.

## Limits

- `updates.json` is not pinned. A forged `none-found` could bring back a retracted article. Record
  `provenance.noticesSha256`.
- `archive.db` is hashed and then opened, so the two steps are not atomic. That is acceptable in a private lab
  directory and is not a defence against a concurrent writer.
- The reviews are model reviews without clinical sign-off. Every hit carries its own `boundary` and `useRisk`, and the
  integrator should keep them beside the case.

## Removal

Remove `retrieval.py`, the search-only overlay in `retrieval_review.py`, their tests
and this document together when a replacement can reproduce the exclusion and
coverage controls. The paired planner accepts any index with the same contract.
The blind builder and production code do not use this development index.
