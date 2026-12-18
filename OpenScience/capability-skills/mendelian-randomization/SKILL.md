---
name: mendelian-randomization
description: Run EviMed's managed Mendelian-randomization specialist and preserve its GWAS, statistical, sensitivity-analysis, and STROBE-MR boundaries.
metadata:
  evimed-agent: mendelian-randomization
---

# Mendelian randomization

Use this skill to assess a causal exposure-outcome relationship using genetic
instruments. It is not a generic association analysis. Require an explicit
exposure and outcome, and distinguish forward from bidirectional analysis.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## Execute the managed analysis

Send `action=start` with only the declared analysis inputs; omit `waitSeconds`
on `start` and `capabilities`. Keep the returned `jobId`: it is the only job id
you may write down. Do not substitute a platform run or session id, and do not
claim results the managed worker did not compute.

1. Call `mcp__evimed__mendelian_randomization` with `action=capabilities`. Report
   missing R, model or Python runtime explicitly. Missing OpenGWAS credentials
   blocks OpenGWAS data, text-based GWAS selection and online LD clumping; it
   does not block open GWAS Catalog studies (below) or two supplied local files
   with declared preclumped instruments.
2. Start the job with the normalized exposure, outcome, language, direction and
   the explicit source objects below when using uploaded files.
3. Read the result with `action=status`, that `jobId` and `waitSeconds=45`. The
   call returns as soon as the job's state changes, so there is nothing to poll
   on a timer; call again only when one has returned with the job still running.
   The engine's own wall clock ends a job that overruns, so keep no call count of your own: stop at a terminal state, or when `updatedAt` has not moved for 10
   minutes, and write down the state you saw.
4. **A source that cannot be reached ends the run's attempts on it.** When an
   answer names `mr_open_source_unavailable` for a host, do not start another job
   against that host in this run: a second attempt meets the same refusal and
   costs the person the wait. `mr_input_remote_auth_required` (the OpenGWAS token
   is missing or expired) is the same: no OpenGWAS job will run until the token is
   renewed, so start none, and use GWAS Catalog studies or local files instead. Report what the engine said, what completed, and
   the ways forward (another source: GWAS Catalog accessions, or two local files
   with declared preclumped instruments; or later).
5. Do not invent SNPs, instrument counts, F statistics, effect estimates,
   heterogeneity, pleiotropy, Steiger direction, or sensitivity results. Those
   values come from the deterministic MR engines and their files.

## Settle the pair before reading any estimate

The design questions an MR answer rests on are decided per side, from what a
tool or the catalogue returned, and stated before the results:

- **Readable source.** Each side is a resolved accession or local file that a
  tool answer showed; a study never resolved, or a harmonised file never
  downloaded, is "not established", and is not recommended as available.
- **Ancestry and sample.** State each side's ancestry and sample size as its
  source gives them, never a header that generalises one side to both. Unequal
  ancestry between exposure and outcome is a design limit of the pair, named as
  such, not only a limit on generalisation.
- **Scale.** Exposure unit and outcome scale (continuous, log odds) as the
  sources document them; see Scientific scale below.
- **Overlap.** Name the cohorts each paper reports and any shared between them.
  Do not cite a biobank or consortium as overlapping unless both sides' papers
  list it.
- **The three instrumental-variable assumptions** (relevance, independence,
  exclusion restriction) each get the check that bears on it, what that check
  showed, and what it cannot show. With no estimate, name the check that was
  planned and what it would have needed.

Counts about the run itself (attempts, sources tried, refusals) are counted from
the run record, and the summary uses the same count as the table. Remedies the
person cannot carry out (renewing a platform credential, restoring a download
route) are not presented as their next step; give theirs: other studies, two
local files, or a later retry.

## What the report says about the estimate

The engine decides, in code, what each estimate lets a report say, and states
it in its own conclusion: a direction is written only when the 95% interval
excludes the null and p < 0.05; with several exposure-outcome pairs the
threshold is 0.05 divided by the number of pairs, and a pair that passes only
the nominal threshold is *nominally significant* and establishes nothing; an
interval that contains the null is "no association detected, direction not
established". Write the engine's verdict in its terms and add no causal
sentence, direction word or mechanism it does not state. The primary estimate
is the one the engine names as primary; the others are sensitivity analyses
that agree or disagree with it, not alternatives to choose among.

Report what the engine computed, estimator by estimator: each estimate with its
interval and p value as displayed; an estimator the engine declined (too few
instruments for Egger or MR-PRESSO, a variance that could not be estimated) is
named with the reason the engine gave, and no number is written for it. Zero
instruments, weak instruments, unresolved sample overlap, harmonization failure
and missing sensitivity checks are limits on the affected calculations;
preserve the available source rows and completed results. Statistical
significance does not by itself establish a valid causal interpretation.

**Nothing analysed is never a success.** If the job did not start, failed, or
returned no estimate (no instruments, nothing harmonised), the first lines of
the report and the reply say that no causal estimate was obtained and why, and
the deliverable holds what exists: the instrument selection, the harmonisation
record and the partial files the job returned. It is not written as a finished
study around an empty result.

## Open GWAS Catalog sources (no OpenGWAS token)

When OpenGWAS is blocked, or the requested study is on the NHGRI-EBI GWAS
Catalog, give both sides as catalogue studies:
`{"type": "gwas_catalog", "accession": "GCST..."}`. Find the study from its
paper (`mcp__evimed__literature_search`), then pass that PubMed id as
`{"type": "gwas_catalog", "pubmedId": "..."}` or an accession a tool result
showed you; a paper with several studies is refused with the list to choose
from. Never write an accession or PubMed id you have not seen in a tool result.
A bidirectional request is one job: the engine builds the reverse pair itself
(the outcome study's own instruments as the exposure) and keeps the forward
result if the reverse pair cannot be built, saying why. A pair with one or two
instruments is analysed, not refused: one gives a Wald ratio, two an
inverse-variance-weighted estimate with the two per-variant Wald rows, and every
method that needs more instruments is declined by name in `skipped_analyses`
with the count it needs; the report names the declined methods and their reason.
When the instruments come from a curated list of lead associations rather than a
genome-wide scan (`instrument-selection.json` says which, and how many were
listed), the report says so in those words and never calls it a genome-wide count.

The engine reads the catalogue's harmonised files itself: exposure variants at
p < 5e-8, clumped by PLINK against an LD reference when the deployment has one,
otherwise one variant per 10,000 kb window (a distance-based approximation;
no LD was measured and independence is not established), and the outcome's rows for the same variants;
a variant missing from the outcome is dropped, never proxied. Report both
accessions and PubMed ids, and the ancestry and sample size as the catalogue
states them (`mendelian-randomization-open-sources.json`; `sampleMetadata` has
the sample size and case-control design as numbers, and `sampleSize` says which
rows took the study total because the file has no per-variant n), the selection method
and counts (`instrument-selection.json`), and the variants unavailable in the
outcome. On every path, `harmonisation.json` in the analysis data gives the
instruments retained, dropped as palindromic-ambiguous and missing from the
outcome: report those numbers, not your own count. The catalogue cannot tell whether two studies share participants:
name the cohorts the papers report and never claim independent samples.
Keep `inputs/open-*.csv` and the replay package: they are the rows analysed.

## Uploaded local GWAS inputs

Uploaded source objects require the configured isolated hosted MR adapter. If it
is absent, stop with the reported dependency error; do not switch to same-container
execution or silently replace the supplied data with a remote text search. The
legacy text-only fallback and the independent `run_mr_local` library remain separate.

Use the workspace-relative paths returned by upload, such as `data/bmi.csv`.
Inspect the actual headers and ask for any unresolved exposure/outcome roles or
column meanings. Never infer that instruments were clumped from a small row
count, a filename, or statistical significance.

For a local source, pass `type: "local_file"`, `path`, `columnMapping`, and a
JSON boolean `instrumentsPreclumped`. The mapping must explicitly name all seven
keys: `snp`, `beta`, `se`, `effect_allele`, `other_allele`, `eaf`, and `pval`, each
pointing to a distinct original header. Optional `samplesize` maps a per-variant
sample-size column without replacing those values by catalogue totals. Optional `sampleSize` and `population`
are provider declarations, not independently verified repository metadata.
`instrumentsPreclumped: true` requires `clumpingProvenance` identifying the source
and instrument-selection method. Do not invent this statement or change a false
flag merely to make a failed request pass.

Whenever a local source is used, specify both `exposureSource` and
`outcomeSource`. For forward analysis without an OpenGWAS credential, use
GWAS Catalog sources, or both must be local and the exposure instruments must be
declared preclumped with their provenance. For bidirectional analysis, each side becomes an exposure and must
independently satisfy that condition. The input manifest retains
`provided_local_data`, `supplied_not_independently_verified`, and
`ld_rechecked: false`; supplied selection is not an LD verification performed by
this run.

A mixed request may give the remote side as
`{"type": "opengwas", "gwasId": "<explicit source identifier>"}` only with the
existing configured OpenGWAS credential. A missing credential is a blocker, not
permission to claim an authenticated result. Omit both source objects for legacy
remote text selection; explicit remote-only source pairs are not supported here.

Only ordinary UTF-8 CSV/TSV files are accepted, up to 128 MiB and 2,000,000 rows
per file. Missing/duplicate headers or SNPs, nonfinite values, invalid SE,
frequency or p-value, unsafe paths, or changes after admission fail visibly.
The accepted request and file bindings are held in protected project metadata,
outside the customer workspace mount. Workspace notes or `.jobs` files cannot
replace that accepted queue record. Status is read from the same protected queue.

The worker preserves original uploads and stages standard columns under fixed
filenames in its isolated execution directory. Its in-memory provenance reaches
the fixed runner through an anonymous pipe; a workspace-editable manifest is
never the authority. Published input copies and the manifest remain relative,
reproducible artifacts; never rename, overwrite or replace those bound copies.

## Deliverables

Write `mendelian-randomization-report.md` with the question, instrument sources,
harmonization, primary and sensitivity estimates, diagnostics, interpretation,
limitations, and STROBE-MR-aligned discussion. Write
`mendelian-randomization-run.json` with `terminalStatus` (the job's own final status word, copied from the tool's last answer; `engineStarted: false` when no job started) and exact returned
artifacts; the platform reads those machine fields to say plainly that nothing was computed. Every number must match the managed analysis output. For local inputs, also preserve `mendelian-randomization-inputs.json` and the returned standard input CSV artifacts. The manifest binds original relative paths, byte counts, SHA-256 digests, actual mappings and supplied clumping provenance; retain it without adding repository IDs, years, or absolute host paths.

Numbers in prose and tables are the engine's display strings. Each record that
carries a statistic has a `display` beside its raw values, rendered to one
convention: ratios (OR, ROR, PRR, EBGM) and their intervals to two decimals, p
values to two or three decimals and `<0.001`, with genetic studies writing
smaller p values as 3.5×10⁻¹¹, other estimates to three significant figures,
percentages to two, counts with thousands separators. Write those strings as
they are; the raw values are for machines and replay. A number the engine does
not display is written to the same convention, never with more digits.
In `mendelian-randomization-run.json` each result has `display` (instruments
and F statistics, Steiger, MR-PRESSO, Radial MR, contamination mixture), and
each entry of `mr_results`, `heterogeneity` and `pleiotropy` has its own.

Scientific scale and denominators. Each source can carry optional `effectScale`
with `unit`, `transformation` and source-linked `evidence`; these are declarations,
not proof of repository confirmation. Results preserve `exposure_scale` and
`outcome_scale` with unknown, declared, repository-reported or conflicting status.
Use only the documented unit and transformation. Unknown units mean per source
exposure unit, never automatically per SD from the phenotype name, F statistic or
coefficient. A documented SD applies to that exact transformed or original trait;
retain beta, OR and CI unchanged. Preserve a declaration/repository conflict as a
limitation rather than choosing a convenient unit.

Keep catalogue sample totals distinct from `variant_sample_sizes` and the
`originalVariantSampleSizes` recorded before any existing catalogue-N fill.
Neither denominator establishes exact ancestry shares in the analyzed variants.
`sample_overlap` records unknown or possible overlap from the prefix heuristic;
this does not measure overlapping participants, independence, or the direction
or magnitude of bias. Discuss directional mechanisms only conditionally with
explicit assumptions and actual overlap evidence. F>10 is a diagnostic heuristic,
not proof of instrument validity; skipped Egger/PRESSO remains skipped. Use the
same qualified wording in the final reply: instrument strength supports, but does
not prove, the relevance assumption. An Egger intercept that is not significant
does not rule out pleiotropy, and a significant PRESSO result does not on its
own prove which assumption failed. Unknown overlap does not by itself establish
narrower confidence intervals or any specific bias direction.

The engine reports no statistical power: power exists only for a stated causal
effect. When a power or minimum-detectable-effect statement is wanted, compute it
with `mcp__evimed__research_calculate` method `mr.power` (the outcome sample, R²
or mean F with the instrument count and exposure sample, the case fraction for a
binary outcome, and either the causal effect or a target power), and state its
inputs. When the overlap fraction is known, `mr.overlap_bias` gives the
approximate bias towards the observational association (overlap / F); without a
known fraction, say the overlap is unquantified.

A failed managed job may return top-level `artifacts` with `partial-research.json`,
`partial-research.md` and bounded scientific CSV projections. Keep the original
failed state and error code. Inspect only the returned public artifact paths;
private diagnostics, runner logs and model responses are not deliverables. Use
available primary numbers when explicitly marked available. With 0–2 candidate
or retained variants, preserve observed source/selection/harmonized rows and
state that unsupported downstream estimates were not computed. Candidate rows
before clumping are not independently verified instruments. Missing modules are
not negative findings, and an incomplete job is not a successful full analysis.

Direction and outliers. `display.steiger.status` is `computed`,
`not_computable` or `failed`; when the test was not computed, say that
direction was not tested and why, from its `reason`. The test approximates each
variant's r² from its p-value and sample size and treats both traits as
quantitative; for a case-control outcome (`case_control_study` in the outcome
metadata) say that this is the observed-scale approximation. `display.mr_presso`
gives the global test, the variants the outlier test removed, the
outlier-corrected estimate and the distortion test: report the corrected
estimate beside the IVW estimate, or its `reason` when there is none. An
`outlier_resolution` above 0.05 means the simulation could not resolve the
outlier threshold for this many variants: say the outlier set is unstable.

For paired local inputs with a declared-preclumped exposure, preserve the
returned `analysis-data/<pair>/replay/` package in full: its complete manifest,
exact input CSVs, options and seed, observed R/package versions, `run.R` and
`analysis.R`. The original run uses that same entry and seed. In a clean copy,
`Rscript --vanilla run.R` replays the local statistical analysis into `results/`
with installed dependencies, without a model, JWT or network. Preserve the
supplied clumping declaration; this does not independently verify LD selection.
Remote and mixed-source runs do not deliver this replay package. Do not claim
reproducible code delivery unless the complete package is in returned artifacts,
or claim that the script regenerates the model-written manuscript.

## Method priors

The statistics are the engine's; the reading of them is yours, and two shipped
skills carry the method priors for it — load them before you write the results:
`statistical-analysis` (the estimand, assumptions and their diagnostics, effect
sizes with intervals, multiplicity, missing data, sensitivity analyses) and
`stats-integrity` (report the estimate and its uncertainty as the software
produced it; no causal reading the design does not support). The independent
review checks the report against the reporting checklist for this design and
traces every stated result to the job's own output files, so a number typed from
memory comes back as a finding. Write each result from the display value the
engine record gives; rounding is checked, not forbidden.

## Before delivering: two passes, applied as edits

Both run once on the finished deliverable, in this order. Each returns a list of
flagged sentences, and each flagged sentence is changed in place with the edit
tool: the file is not written out again, because re-emitting a whole report
loses content and costs minutes. The reviewer is a fresh context, never the
writer.

1. **`traceability-review`** — flags every sentence whose citation does not
   resolve, whose number has no source in the artifacts, or whose figure or
   table does not match the code that produced it. Repair those sentences
   before the next pass: humanizing prose around a citation that does not
   resolve only makes the defect read better.
2. **`manuscript-humanize`** — flags the sentences that read as machine-written
   and rewrites only those, with every quotation, number, citation index and
   claim marker byte-identical. Load the language-matched upstream rules it
   names. It is the last thing that touches the document.

Write what changed and why to `revision-notes.md` in this deliverable's
directory. That file is the designated home for revision notes, replies to a
rejection, and process description; the report itself carries none of them, and
no check reads the notes as report prose.

**What the reader gets.** The deliverable is read by a clinician, pharmacist or
reviewer, not by this platform.

- The package's bookkeeping — which acceptance or checklist item is answered
  where, where a number came from, why an item does not apply — goes to
  `revision-notes.md`, never into a section of the deliverable. A statement
  nobody gave you (conflicts of interest, funding, authorship) is not written.
- Say what a field, status or file means, never its name: 「未排序（未提供评分
  细则）」, not `ranking: withheld`. No JSON keys, enum values, job or run ids,
  file paths, or sentences about this deployment, its tools or its routing.
- A count, sum, share or formula result the run makes itself — sources, rows,
  categories, placeholders — is computed by a script over the file that holds
  the items and copied from its output, with its definition beside it; count
  again after the items change. Where a tool does not state how it computed a
  value, say so; never reconstruct the formula.
- Reference entries — title, authors, journal, year, DOI, PMID — are copied
  from the record the retrieval tool returned, never typed from memory.
- Write in the language of the user's request: a brief written in English gets
  an English deliverable.
