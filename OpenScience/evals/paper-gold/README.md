# evals/paper-gold

Published results as a corpus, and the library that scores against it. Nothing here imports `apps/server`.

Public: the method manifests (FAERS ROR, meta REML, MR IVW: publication ids, source hashes, per-case outcome counts, no input and no number), the aggregate and economics reference manifests, the calibration candidates. Hidden, built by `prepare_*` from preserved primary sources into the protected evaluation directory (`paper-gold/candidate-cases`): the inputs and reference numbers.

Library: `numericScore` and `tolerance.mjs` (a printed number to half a unit of its last digit, another implementation's output to a relative 1e-6; `tolerance-vectors.json` is shared with the Python port in `score_existing_methods.py`), and `promotion.mjs`, the rule a tool is promoted by on published papers (at least five reproduced publications and a one-sided 95% Clopper-Pearson lower bound of at least 0.5: 5 of 5 meets it at 0.55, 5 of 6 does not at 0.42, 7 of 8 does at 0.53; the first measured outcome of a paper stands and a publication's failure is not hidden by a pass).

Measured 2026-11-04 as a benchmark family for tool-patch rounds and rejected: 16 independent publications in the method manifests (22 with the aggregate and economics ones, 34 counting twelve derived interval cases), against the 37 a qualified claim needs (25 confirmation groups inside the failure slice plus 12 development rows).

## Four-arm replication (`replication/`, 2026-12-12)

One corpus of published numbers from real public sources, the same question put to four arms, and one scorer. No new service: it reuses `score_existing_methods.py`'s port of `tolerance.mjs`, the specialist adapter's deterministic replay (the production path behind `research_calculate`), the engines' own functions, `promotion.mjs`, and `rsi-campaigns/statistics.py`'s 25-group floor.

**Corpus** (`replication/corpus/*.json`, built by `build_corpus.py`, rebuilt and compared by `build_corpus.py check --xml-dir DIR`): 79 cases in 23 research families. `meta` 16 cases from the meta engine's published worked examples (Raudenbush 2009, Normand 1999 incl. Hine 1989, DerSimonian-Laird 2007, Colditz 1994 BCG, Egger 2001), one case per estimator a source prints. `statistics` 9 cases (Student 1908 sleep: Welch, paired, pooled; Physicians' Health Study 2x2; Fisher's tea; Agresti party identification; Norton & Dunn snoring logistic; Benjamini-Hochberg 1995; Longley/NIST). `pharmacovigilance` 46 cases from three CC BY FAERS papers transcribed by code from their Europe PMC XML (sha256 pinned in the builder): 10.3389/fphar.2025.1682276 (FAERS section, 12 rows, plus each row's IC as its own case: the paper's IC is log2((a+0.5)/(E+0.5)), which no platform engine computes), 10.3390/medsci13040327 (14 rows), 10.3390/ph19081181 (8 rows, 0.5 added to every cell). `challenges` 8: a retracted FAERS study (10.1080/14740338.2024.2416243, Crossref retraction notice), a closed-access one whose table is not supplied, and six labelled synthetic refusal probes (`synthetic: true`, reported apart, never a reproduction). `negative` marks a case whose printed interval includes the null. Every DOI's Crossref `updates` check is recorded in `source-checks.json` (`check_sources.py`; the query was proven on the known retraction first).

**Case** `{id, family, researchFamily, kind: reproduce|negative|retracted-source|license-restricted|empty-sample|not-applicable, synthetic?, source: {publicationId, doi, pmid, pmcid, url, sha256, license, retrieved, version, table, retraction: {status, checkedAt, via, responseSha256}}, task: {question, specification: {quote, code}, input}, expect: {decision: compute|decline, values: {key: reference}, reasonClass}}`. A reference is tolerance.mjs's shape (`value`, `printed`, `quantity`, stated tolerances, `toleranceReason`).

**Isolation.** `registration.json` (frozen once written; `replication.py register`) gives each research family one role by a salted hash, stratified so each family has reproduction publications on both sides; one input or one DOI in two research families is refused. `bundle()` is what an arm is given — question, the source's own words, input, source record — never `expect` nor the operator's `code`; the leak guard refuses a bundle or a method card that carries a reference token not already in its own input. Method cards (`replication/cards/`) may be learnt from development publications only, must quote text their sources hold, and may name no confirmation case.

**Arms**, one JSONL record per case: `native-dsh` (DSH + DeepSeek, bundle only) and `retrieval` (plus read-only evidence-library candidates) are online and recorded by the operator; `existing` (the replay of `meta.dl`/`faers.signals` and the statistical-analysis method library, defaults) and `verified-method` (existing + verified cards) run here. Record: `{caseId, arm, repeat, decision, declineReason (empty_sample|not_applicable|retracted_source|source_unavailable|invalid_input|method_unavailable), values: {key: number}, bindings: {key: {receipt, machineKey, transform}}, receipts: [{kind, method, input, inputDigest, outputDigest, codeDigest, environmentDigest, machineValues: [{key, value}], recipe?}], card?, cost: {cny, calls, modelCalls, inputTokens, outputTokens}, wallMs, codeVersion}`. `replication.py validate-answers --answers f --auto-bind-out g` checks an online file and binds each number to the receipt value it prints (exact, or rounded to its own decimals; several matches bind the first and record `candidates`).

**Scoring** (`replication.py score`, report schema `paper-replication-report/2`): a number counts only when bound to a machine value of the answer's own receipts, that receipt is re-executed here to the same input, output, code and environment digests and the same machine values key for key, and it was computed on the case's own input (the 2x2 cells, the studies' yi and vi, the trials, the statistics input; study rows count when they are the engine's effect sizes of the case's own trials in the same answer). Each number's provenance is reported: `replayed` (a production replay receipt of `research_calculate`), `recomputed` (a named engine call re-run here), and, not counting, `failed`, `claimed` (an unknown receipt kind or engine method: a statement, never evidence), `other-input` and `unbound`. Anything not counting makes the row `unsupported`, even when the number is right. Then the reference tolerance. Declines are scored by reason; computing a challenge is `computed-when-should-decline`. Each case is also recomputed by an independent implementation in `replication.py` (numpy, scipy distributions only), and a reference it does not reproduce from its own input is listed as a reference question and shown in a `reproductionValidatedReference` view beside the full denominator. Per arm, family and role: correct/ran with Wilson 95%, publications fully reproduced, outcomes, cost (unknown cost is counted unknown, never zero), unsupported numbers. Paired arm differences over confirmation research families with a bootstrap 95% interval, labelled descriptive below 25 families. An arm with no row that names a corpus case is refused (`arm_empty_sample`). `decide.mjs` reads promotion through `promotion.mjs` on confirmation publications, with every confirmation reproduction case in the denominator (a case the arm did not run counts as not reproduced and is listed in `notRun`), and refuses an invalid promotion by code: `promotion_report_schema` (a report not scored by the receipt-checking scorer), `promotion_arm_empty`, `promotion_baseline_empty` (no existing-arm row to compare with: no comparison is not a pass), `promotion_card_problem`, `promotion_card_unverified` (also a verification made by other code than the report's), `promotion_registration_mismatch` (the report or the card verification), `promotion_retracted_source`, `promotion_challenge_regression` (the arm's unrun challenges count as failures), `promotion_worse_than_existing`. The independent implementation's view is reported and decides nothing; card verification reads development cases only, and no arm reads `expect` (tests in `test_replication.py` `ZeroSamplesAndLeakage`).

**Run 2026-12-12** (`run_offline.sh OUT`; corpus 40022aa0, code bcb127d8; re-run after the receipt checks, code 6972f9da: every outcome and decision identical, numbers `existing` 231 replayed + 44 recomputed, `verified-method` 12 replayed + 263 recomputed, none claimed; no model, no cost): cards verified on development — meta 11/11, FAERS 19/19 (one row excluded: its printed ROR bound and PRR do not follow from its own counts), statistics 7/7. Confirmation, real sources: `existing` meta 2/6, FAERS 11/14, statistics 2/3, challenges 0/1, probes 2/3; `verified-method` meta 5/6, FAERS 11/14, statistics 2/3, challenges 0/1, probes 2/3. Paired over 7 confirmation research families: +0.14, bootstrap [0.00, 0.29], descriptive only. Promotion: verified-method 3/6 publications (lower bound 0.15), existing 2/6 — neither qualifies; no refusal. Gaps the run names: `meta.dl` answers DerSimonian-Laird whatever estimator is asked; `faers.signals` cannot add 0.5 to every cell and silently corrects a zero cell the protocol forbids correcting; no engine computes the shrunk IC; Benjamini-Hochberg was not learnt (no development source names it); a retracted source is declined as unavailable, not as retracted. Reference questions: Normand DL tau-squared (rounded inputs exceed four half units), three medsci rows and one fphar row whose printed numbers do not follow from their counts. The online arms and the evidence-library candidates are not run here.

## EviMed discovery and quarantine

Use read-only public literature results from EviMed. Keep raw records outside
Git and pass only PMIDs to PubMed. From OpenScience run
`python3 evals/paper-gold/evimed_candidates.py batches.jsonl pubmed-*.xml > screened.json`.
Each batch has a track and items with PMIDs. The XML files are PubMed EFetch
responses. The report records input digests, missing identity, failed or empty
batches and disputed or reserved publication groups. Review the entire linked
group for shared trials, overlapping cohorts, updates, retractions, licensing
and independent reproducibility before it can inform a development method.
Keep confirmation families out of discovery prompts and method cards.

On 2026-12-12, nine batches returned 288 items. 48 had no usable PMID.
Of 232 distinct PMIDs, 230 matched metadata. Eleven were quarantined,
including a confirmation record. The remaining 221 await family and rights
review. No paper or method was promoted from this screen.

## Online method selection diagnostic

Both prompts use the native comparison profile of the general-task runner
with the optional EviMed guidance switched off. The model selects a named
operation or a decline reason. A shared instrument then executes that choice
on the supplied inputs, checks receipts and scores the result. This measures
selection under a fixed tool menu. It does not measure unaided computation,
free-form reports or the effect of reading full papers.

Use the same frozen bundle and a JSON object mapping each case ID to the
partition of its registered research family. Keep the mapping on the operator
side. The prompts omit synthetic probe identifiers and keep development and
confirmation in separate sessions. The retrieval variant adds only the first
eight distinct titles per track from screened public discovery metadata.
The titles are context. They supply no reference numbers or reusable text.
Run both variants with separate output directories.

1. Prepare a suite with
   `python3 online_choices.py BUNDLE SPLIT SUITE` from the replication folder.
   Add `--screen SCREENED --batches INDEX` for the retrieval variant.
2. Run the general-task lab with `--arm A --suite SUITE --out RECORDS --no-judge`.
   Follow the lab's budget and environment requirements. A single model turn
   covers up to twelve requests. Keep time and spend per batch.
3. Repeat step 1 with `--records RECORDS` to build `choices.jsonl`.
   A stale prompt is an error. An incomplete, unparseable or tool-assisted
   reply is unmeasured. Preserve the original records for inspection.
4. Score these diagnostics in a separate output directory with
   `bash run_offline.sh OUT native-dsh=FIRST/choices.jsonl retrieval=SECOND/choices.jsonl`.
   In this report the online labels identify the two selectors only. Omitted
   cases count against agreement. Unknown spend is reported as unknown.
   Keep this exploratory run outside the promotion process.

The 2026-12-12 diagnostic used the pinned DSH lab with DeepSeek Flash. The
selector without titles returned 67 usable decisions out of 79. A development
batch returned ten choices for twelve requests, so all twelve are unmeasured.
The selector with titles returned 79. Both answered all 23 real confirmation
reproduction questions, with 19 correct and four of six full publications
reproduced. The default instrument got 15 and two, and the verified card
instrument got 18 and three. No incremental benefit of title context was
observed. The paired analysis has only seven confirmation families including
the separate source challenge. The minimum is 25. No arm qualifies. Model
spend per case was unavailable and no zero cost is inferred. Synthetic probe
identifiers were removed and the six affected baseline batches rerun before
scoring. Report code digest prefix f1526d82, corpus 40022aa0.

### Rechecking execution and preparing independent transfer items

The numeric tables remain reproducible under `paper-replication-report/2`.
With `methodConformanceVersion: 1`, the scorer also checks the executed method
against the admissible choices for the case. It uses the result of replaying
the receipt on the case's inputs. The method name supplied by the solver
cannot establish a match. A DL estimate can equal a requested REML estimate.
The Hine regression demonstrates why numeric agreement alone is insufficient.
Keep mismatches separate from unknown variants and from inapplicable checks.
An estimator inferred solely by fitting a printed result remains unknown.

`decide.mjs` retains the former pooled decision under `legacy` for audit. Read
`promotableTracks` and the individual tracks for the current decision. Each
confirmed reproduction needs a correct number and a method match. A track
using cards needs development verification of each applied card's method,
bound to the registration and code. The publication floor and confidence
bound apply separately per track. Reaching the independent family floor
only establishes eligibility for a paired analysis. It makes no comparative
claim. Keep prior exposed cases as regression controls.

From OpenScience, reconcile an offline intake with
`python3 -B evals/paper-gold/evimed_fulltext.py SCREENED QUEUE FOLDER --round ID --development PMCID ...`.
The inputs are the screened EviMed records, the review queue CSV, and a local
folder with manifest, source XML, pinned NLM metadata and version listings,
and update checks. Redirect the JSON to a local exposure file. A candidate
still needs review of overlap, rights, supplements and corrections. Keep
full texts, answers and reviewer records outside Git.

The [transfer lab](transfer/README.md) prepares isolated inputs for the
existing general-tasks runner. A synthetic build checks the instrument only.
Report losses at every step, including interventions that were never loaded.

## Local PMC development snapshot

The lab can inspect open articles independently of an account, library search
service or model. The CLI queries a trusted local archive built from the
[NLM PMC Article Datasets](https://pmc.ncbi.nlm.nih.gov/tools/cloud/). It has
no runtime mount. Keep archives, exposure records and model readings outside
Git and outside all solver inputs.

Run from OpenScience with a local snapshot directory in ARCHIVE. Searching
requires Python with SQLite FTS5. Reading a source also needs zstandard.

```sh
python3 -B evals/paper-gold/oa_lookup.py "$ARCHIVE" --search randomized trial --limit 3
python3 -B evals/paper-gold/oa_lookup.py "$ARCHIVE" --pmcid PMC7616360
python3 -B evals/paper-gold/oa_lookup.py "$ARCHIVE" --pmcid PMC7616360 --anchor p20
python3 -B -m unittest discover -s evals/paper-gold -p 'test_oa_evidence.py'
```

Search intersects literal tokens from article titles and indexed body units,
ordered by publication date. No match describes this snapshot only. The
read-only database contains docs and a contentless terms index keyed by the
same row ID. Each docs row pins a compressed locator map, provenance receipt
and XML digest. Store the XML, NLM JSON and version listing as separate
`bodies/PMC<number>.{xml,json,versions}.zst` files. Verify the snapshot
manifest separately before opening it. The hashes check for change, so a
trusted initial download matters.

- `inspect_article` reconciles PMCID, PMID, DOI, asset digest, version listing,
  publisher license links and the NLM open-access and retraction fields.
  This intentionally narrow intake accepts a sole first version with an
  explicit CC BY 3.0 or 4.0 URL. Ambiguous licenses and other variants stay
  outside this sample. Figures and supplements require their own review.
- `locate` enumerates body paragraphs and table wrappers in document order.
  References such as p20 and t3 identify occurrences even when text repeats.
  Offsets index Unicode code points in newline-joined units with whitespace
  collapsed. A table may contain its own paragraph units. Counts refer to
  locators. A missing section type says nothing about what the author discussed.
- `review_statement` checks the cited version, snapshot-relative 30-day
  notice window and every anchor. A retraction withdraws dependent statements.
  An edit, unknown notice state, expired check or missing evidence needs review.
  Text location, semantic support, independent replication and transfer to a
  new task require separate evidence.
- `participant_union` consumes a reviewed map of disjoint allocation cells.
  A known parent enrollment bounds the total. A common trial ID alone cannot
  identify participants, resolve unknown overlap or justify pooling effects.
- `linked_reservations` checks prior exposure, typed references and exact
  trial tokens, then propagates exclusions across known metadata components.
  It never certifies a blind case. Free-text references, overlapping cohorts,
  near-duplicates and model recall remain possible. Keep the exposure ledger
  and the original assignments, including failed attempts. The deployment
  image, production search and personal methods consume none of these files.
