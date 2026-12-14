# Archive paper cards and knowledge atlas

Offline lab pipeline for a frozen open-access JATS archive. Stage 1 extracts evidence-linked paper cards. Stage 2 builds cross-paper knowledge objects, per-tool atlases and a lexical search index. The existing paper-gold transfer index serves the separately curated, frozen readings.

## Run from OpenScience

```bash
python3 -B evals/research-knowledge/extract.py --archive ARCHIVE --out DRY_OUT \
  --dry-run --sample stratified --limit 200
python3 -B evals/research-knowledge/report.py --out DRY_OUT
python3 -B -m pytest -p no:cacheprovider evals/research-knowledge
```

Continue with the verified `cards.jsonl` from extraction or the synthetic
`evals/research-knowledge/fixtures/cards.jsonl`. The stock stage 1 dry-run sizes
prompts and produces empty cards. The fixture's hand-authored responses pass
through stage 1 with `fixtures/build.py --archive FIXTURE_ARCHIVE --out FIXTURE_RUN`
using fresh directories. Its journals, families, findings and PMCIDs are fictional.

```bash
# For a real archive, build the registration map first. Omit --families and
# --archive for the standalone synthetic cards.
python3 -B evals/research-knowledge/families.py --archive ARCHIVE --out KNOWLEDGE
# Optional clustering step. Omit --aliases from condense to use the lexical fallback.
python3 -B evals/research-knowledge/aliases.py --cards CARDS --out ALIAS_RUN --dry-run
python3 -B evals/research-knowledge/condense.py --cards CARDS --out KNOWLEDGE \
  --archive ARCHIVE --families KNOWLEDGE/families.json --aliases ALIAS_RUN/aliases.json
python3 -B evals/research-knowledge/atlas.py --objects KNOWLEDGE/objects.jsonl --out KNOWLEDGE
python3 -B evals/research-knowledge/index.py --cards CARDS --objects KNOWLEDGE/objects.jsonl --out KNOWLEDGE
python3 -B evals/research-knowledge/query.py --index KNOWLEDGE "random effects" \
  --tool meta-analysis --kind method --since 2024 --limit 8
```

The archive contains `archive.db` and `bodies/PMC*.xml.zst`. Python uses the installed `zstandard` module or the `zstd` binary. Output goes in a separate directory. Sampling rotates journals and years deterministically and excludes current documents listed in `holds`. Dry-run calls the fake client and projects spend with estimated input, 4,096 output tokens per article and zero cache hits. The input estimate is one token per four UTF-8 bytes plus chat framing. Dry-run cards are marked simulated.

An authorized paid run uses a fresh output directory, omits `--dry-run`, and requires `--max-cny` and `DEEPSEEK_API_KEY` in the environment. Clear the actual outbound text for personal details and confirm the campaign budget before starting. The text builder omits author metadata and acknowledgements. Names and personal details can still occur in titles, body text, tables and captions. The default endpoint and model match OpenScience's gateway and config (`https://api.deepseek.com`, `deepseek-flash`). The client uses HTTPS with redirects disabled. A call has a 120-second wall-clock deadline and up to three attempts on transient failures. `--price-in`, `--price-out`, and `--price-cache-hit` are CNY per million tokens. `--price-multiplier` scales all three.

## Outputs and evidence

- `cards.jsonl` stores source identity, SHA-256 of the verified XML, licence, truncation and cut section IDs, and the card or failure reason. The card contains design, topics, question, units, methods, findings, limitations, open problems, pitfalls, and tool suggestions. A card is `empty` when no quote-backed item survives.
- Quotes are checked against contiguous text retained in the prompt after NFKC, whitespace, quote and dash normalization. `quote_start` and `quote_end` are character offsets into `article.build_article(xml).full_text`. Each finding number must appear literally in its quote. Drop counts preserve valid neighbors. Design, topics and tool suggestions get shape checks. Item interpretations, counts in `units.n`, section labels supplied by the model, publication notices and transferability still need review.
- `ledger.jsonl` records each attempt and its provider token counts when available. `cost_cny` is the observed charge estimate from those counts. `charged_cny` is the amount counted toward the cap and includes the full reservation when usage is unknown. Dry-run attempts cost zero. `STATUS` records start, every 250 completed articles, and the stop reason. The report uses the latest card per PMCID and all ledger attempts.
- Before dispatch the batch reserves one estimated token per prompt UTF-8 byte plus framing and the maximum completion. The cap is cumulative for the output directory. The reservation assumes the endpoint respects the completion limit, prompt bound and supplied prices. An observed overrun stops dispatch with `usage_exceeded_reservation`.
- A repeat run in the same directory skips completed or empty cards and retries failures. Use the same frozen archive, model and endpoint. SIGINT or SIGTERM stops dispatch and drains outstanding calls within their deadlines. After a crash the runner removes torn trailing records and conservatively charges interrupted reservations. If a call completed before its card was durable, resuming may call the article again. An exclusive directory lock keeps concurrent writers from sharing an output directory.

Stage 2 counts distinct families. Unknown families contribute quotes and no
support. Design counts can overlap. `families.py` verifies each XML hash and
writes a separate PMCID-to-family JSON map. It joins existing families through
shared trial and review registrations, choosing the smallest family ID in
lexical order. Explicit registration fields in front matter, abstract and
methods take precedence over a single unambiguous inline registry pair or
publisher-linked trial ID. Bibliographic cross-references disqualify a paragraph.
The audit counts discussion/reference-only IDs separately and measures how
many more families would collapse if they participated. It cannot establish
ownership in free prose. Cited registrations without citation markup can
still overmerge. Unregistered cohorts and IDs only in declarations can be missed.
Use the same complete map for condensation, time splitting and the blind draw.

Each kind and canonical name has one object. Problem names are statements
merged only by lexical normalization. Topics are searchable metadata.
Evidence retains up to eight examples, including article-level `suggested_tools`
with reasons. Object counts per slug use distinct contributing reports before
sampling. Search without a tool by default. A match means at least one report
suggested that use. It does not establish item applicability. Untagged items
remain searchable. `reviewed_exclusions.json` contains exact (slug, full reason)
pairs reviewed as inapplicable in the frozen extraction. New wordings need
review. Remove the list when fresh extraction no longer produces these errors.

With `--archive`, section IDs and titles come from verified full-text offsets.
The background flag follows JATS intro/background sections, the first body
section and their descendants. Without XML it is unknown (null). A structural
flag cannot determine whether a study answered the question. Bundle exemplars retain
these flags, including background passages. For mixed statements the atlas recomputes support and examples
from unflagged reports. Each atlas orders methods by family support, lists up
to ten pitfalls and ten problems in Markdown and provides all entries in JSON.
Rebuild the offline index and bundle from matching v2 objects. The adapter
also reads legacy v1 scalar tool slugs until all volumes have been rebuilt.

`aliases.json` stores global method and pitfall maps, `summaries` and drop counts
in `checks`. Start a fresh alias run when migrating from tool-specific batches.
Aliases are batch-local. The fake client supplies lexical aliases and leaves summaries empty. Paid aliasing
uses the stage 1 key, prices and reservation flags. Review the outbound names
and sample quotes for personal details and confirm the campaign budget first.
Resume in the same alias directory with the same verified cards, model,
endpoint and prices. Successful batches are reused. Partial results use the
lexical fallback for names outside completed batches. The alias ledger's
`pmcid` field identifies a batch by digest. The number check rejects quantities
absent from the cluster's quotes. Summary meaning and equivalence require review.

BM25 covers object names, statements, topics, exemplar quotes and card findings.
`--since` checks the latest known year while returning the full object's support
and exemplars. Chinese text tokenizes as character bigrams. Since the archive is
English, Chinese queries match through shared terms, numbers and identifiers.
No lexical match returns `{"status":"empty","results":[]}`.

## Read-only research knowledge search

Build the optional evidence adapter snapshot from matching verified cards and condensed objects.
The builder streams through a disk-backed index beside the output, so allow space for both the temporary index and the new snapshot.

```bash
python3 -B evals/research-knowledge/bundle.py --cards CARDS --objects KNOWLEDGE/objects.jsonl \
  --out KNOWLEDGE/research-knowledge.sqlite --frozen-on YYYY-MM-DD
```

Supply the archive freeze date when known. The digest covers sorted verified
PMCID and XML hash pairs. Set `SOURCE_DATE_EPOCH` to fix the UTC build timestamp
for byte-for-byte rebuilds with the same SQLite version. Publication uses an
atomic replacement. Copy the completed file into the `evimed-research-knowledge` volume (mounted read-only at
`/knowledge` in the evidence adapter, outside the data volume's backups) as `research-knowledge.sqlite` and point `EVIMED_RESEARCH_KNOWLEDGE_SEARCH_URL`
at the adapter's `/api/v1/evimed/research-knowledge-search` route. Health reports
`researchKnowledge` separately from readiness. An unset URL leaves the tool
unconfigured. The read-only route distinguishes unavailable files from empty
matches. BM25 ranks lexical matches, including Chinese bigrams, without translation.
The latest year filter preserves full family and report counts and up to eight
linked quotations. Use current literature to check gaps and conflicts.

### Publication notices

Before rebuilding an archive snapshot, freeze a dated PubMed notice check.
Use a fresh cache for each planned check date and reuse that cache after an
interruption. The scan requires a manifest with one unique PMID and PMCID per
article. It sends the PMIDs and the research-lab tool identifier to PubMed
EFetch, with no contact details. A cache saves only identifiers, notice dates
and fetch timestamps. It reserves requests before dispatch and stops before
100 attempts. An interrupted batch can be fetched again within the remaining
budget. A complete check emits `notices.jsonl` and `notices.meta.json` with its
SHA-256, checked PMCIDs and first and last fetch times. Keep the two files together.

```bash
python3 -B evals/research-knowledge/corrections.py --manifest ARCHIVE/manifest.jsonl \
  --cache NOTICE_CACHE --out DATED_CHECK_DIR
python3 -B evals/research-knowledge/bundle.py --cards CARDS --objects KNOWLEDGE/objects.jsonl.zst \
  --notices DATED_CHECK_DIR/notices.jsonl --out KNOWLEDGE/research-knowledge.sqlite \
  --frozen-on YYYY-MM-DD
python3 -B evals/research-knowledge/trace.py PMC123 --manifest ARCHIVE/manifest.jsonl \
  --cards CARDS --objects KNOWLEDGE/objects.jsonl.zst --notices DATED_CHECK_DIR/notices.jsonl \
  --families KNOWLEDGE/families.json --bundle KNOWLEDGE/research-knowledge.sqlite
python3 -B evals/research-knowledge/trace.py --counts --cards CARDS \
  --objects KNOWLEDGE/objects.jsonl.zst --notices DATED_CHECK_DIR/notices.jsonl
```

Compressed object input streams through the `zstd` binary. Only notices linked
from the affected article are attributed to it. The inverse link on the notice
itself points to a different article. A PubMed `Retracted Publication` tag also
counts as a retraction when no linked notice ID is available.

An object is excluded when any of its contributing articles is retracted,
because its aggregate statement and counts incorporate that contribution.
Correction and concern flags preserve the object and disclose the contributing
notices. If both exist, `sourceStatus.status` is `concern` and `sourceStatus.notices`
contains both kinds. Each notice carries the affected article identifiers,
the linked notice PMID and date when available, and its fetch timestamp.
For a bundle carrying the check metadata, an absent `sourceStatus` means the
check found no qualifying PubMed notice for the contributing articles at that
date. PubMed links do not establish the effect of a correction or independently
evaluate the paper. For a complete check with zero notices, the receipt records
coverage and the SQLite bytes remain identical to a build without notices.

The trace lists object IDs and kinds, the specified source's family and the
object's family count. With `--bundle`, it inspects the published items and
reports present, flagged, excluded or missing objects. With `--counts`, it
computes expected disposition without creating a snapshot. Counts by notice
kind can overlap.
