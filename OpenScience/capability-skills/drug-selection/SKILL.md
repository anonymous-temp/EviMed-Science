---
name: drug-selection
description: Compare candidate medicines for a formulary decision using traceable evidence, qualitative comparison, and reproducible conditional scoring with an explicit rubric.
---

# Drug Selection Evaluation

Use this workflow for formulary admission, substitution, or candidate comparison. It is an evidence and scoring assistant; external approval workflows are out of scope and it does not make a procurement, reimbursement, or patient-level treatment decision.

Unless the user requests another language, interact and write deliverables in Simplified Chinese. Preserve official medicine names, identifiers, currencies, units, and source titles when translation would reduce traceability.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## 1. Bind the decision scope

Require candidate medicines and one indication. First call `mcp__evimed__drug_selection_evaluation` with `action: requirements`. Ask only for missing information that prevents identifying the comparison. Continue with a qualitative evidence comparison when a scoring rubric or other optional context is absent; leave affected fields explicit and withhold unsupported quantitative ranking. Capture population, jurisdiction, care setting, comparator, budget perspective, product specification, and decision date when material. Normalize every candidate with `mcp__evimed__drug_term_normalize`.

Record the institution's criteria, domain definitions, weights, thresholds, and policy version. Never invent a rubric or silently use equal weights. If no explicit quantitative rubric is supplied, deliver a comparison table by domain instead of a ranking: one row per domain and one cell per candidate, each cell stating its finding with the comparator, the endpoint and whether the comparison is direct (head-to-head) or indirect (separate trials). The report says in its opening lines that no ranking was computed and why (no rubric was supplied); it sets the candidates' findings side by side and draws no ordering between them. A ranking appears only when the compiler returns one from a supplied rubric, and a rubric is not a comparison basis: two candidates' scores are ordered only when their rows rest on the same comparator, endpoint, population and time window (below). An attributable published rubric may be replayed as a named scenario, with its version and limitations; do not imply that the institution adopted it. Delivery of the evidence comparison does not require a committee approval step.

## 2. Retrieve and freeze evidence

For labels, dose adjustments or costs, read [product evidence](references/product-evidence.md).

For every candidate, call `mcp__evimed__drug_selection_evaluation` with `action: retrieve`. Use `mcp__evimed__drug_label_search`, `mcp__evimed__guideline_search`, `mcp__evimed__clinical_trial_search`, and `mcp__evimed__literature_search` only to fill a declared gap or cross-check a material claim. Use `mcp__evimed__data_source_catalog` and `mcp__evimed__biomedical_source_search` for an identified active-source gap; a catalog-only or blocked source is not evidence.

Use `mcp__evimed__pharmacy_reference_search` only for configured private formulary
context such as name mapping, high-alert classification, route/frequency
normalization, interaction screening, or monitoring hypotheses. Do not convert
an institution-specific row into a universal criterion or score. Verify it
against current official sources and the approved local policy before it enters
an assessment or committee-facing output.

Deduplicate records and preserve the exact query, jurisdiction, source identifier, URL, retrieval time, version/date, and retrieved fields. For every observed fact that carries a number, a label statement or a threshold, store in its snapshot entry the verbatim passage it rests on (`supportQuote`), copied from the text the tool returned and checked with `mcp__evimed__locate_quote`; a fact with no such passage is not stated as observed. A price or label-aggregator copy is not the label: a statement that a product lacks an indication rests on the official record read in full, and a record read only as a preview (no sections read) supports no statement about indications. A count of label records counts those whose sections were read, by script over the snapshot. Bibliographic metadata does not establish study design, outcomes, effect size, certainty, or comparative value. Read the abstract or full text needed for each material conclusion. A failed or empty search is an evidence gap, not a zero score and not evidence against a candidate. A label's publication date alone does not establish that it is current. For material approval, withdrawal or availability claims, check the relevant regulator's later decisions and the exact product's current label for the decision jurisdiction and date. Keep an older label as historical evidence when current status cannot be established; do not infer present availability or a cross-drug difference from asymmetric label wording.

Freeze the retrieval and provenance package in `evidence-snapshot.json` before assessment; the compiler input SHA-256 binds the structured assessment to the supplied inventory. Uploaded files must be marked as user-provided evidence.

Trace the field's landmark trials before you assess: call `mcp__evimed__reference_list`
on the newest guideline and the newest systematic review you retrieved, and screen
the trials and reviews their reference lists name (`mcp__evimed__literature_search`
`pmids` for the abstracts). A trial known by an acronym is missed by keyword queries
and is named in every guideline's references; a guideline Europe PMC does not index
is read with `mcp__evimed__open_access_full_text` or `mcp__evimed__web_read` instead.

## 3. Build domain assessments

Use only these structured domains: `pharmaceutical_properties`, `effectiveness`, `safety`, `economics`, `appropriateness`, `accessibility`, `innovation`, and `other`. For each candidate and domain, record status, rationale, and `evidenceIds` that resolve to `evidence-snapshot.json`.

Keep observed source facts, validated adapter calculations, user-supplied data, and agent interpretation separate. For a trial result, keep each event rate, effect measure, interval, analysis population and source version together; do not combine a rate from the original paper with an effect estimate from a later label as if they were one analysis. Name material discrepancies and their provenance in the table and reply, not only in a limitations section. Before naming a preference for any subgroup, read [subgroup options](references/subgroups.md). A nonsignificant difference is not proof of equivalence. Comparisons across separate trials are indirect; do not infer a between-drug difference merely from one comparison reaching significance and another not.

When reporting a dosing or contraindication range, retain the source's complete lower and upper boundaries, jurisdiction, label version and all conditions; do not generalize an upper threshold to all values below it. When a current local label is unavailable, state that gap without replacing it with a foreign label's conditions. Numeric scores may only be carried from a validated adapter or an explicit rubric. Identify whether its origin is institutional policy, user-supplied rules, or a sourced published scenario. Preserve scale minimum/maximum, direction, weight, denominator, normalization rule, missing-data rule, and policy version. Never turn missing, conflicting, or unassessed data into zero. A figure derived from observed numbers (a number needed to treat, a risk under a rate or hazard ratio, an ICER and its direction) is computed by `derived_calc.py` of the `evidence-numbers` skill and carries the result with the assumptions it prints; a pooled estimate comes from `mcp__evimed__research_calculate`. Where no tool computes the figure it is not stated, and the report says why.

Economics is comparable only when currency, price date, dosage basis, treatment duration, jurisdiction, and perspective are all explicit. Do not invent prices, budget impact, cost-effectiveness, thresholds, or product equivalence. When these prerequisites are incomplete, avoid a definitive ranking.

## 4. Compile deterministically

Call `mcp__evimed__drug_selection_evaluation` with `action: compile`, the exact `selectionDomains`, the rubric as data in `rubricDomains` when one was supplied (each domain's weight, scale and direction), the `priceRows` of each candidate (unit, currency, price date and source type: rows that differ in any of them are not compared), source inventory, and all domain assessments. Give every row a `comparisonBasis`: the comparator, the endpoint as the source defines it, the population and the time window (follow-up or time point) the result was measured in, and whether the comparison is direct (head-to-head in one study) or indirect (each candidate against its own comparator); a label or product fact is `not_applicable` and needs no population or time window. For a direct comparison, cite the shared trial in each row and record its source-defined identifier as `studyId`. Separate studies do not establish a head-to-head comparison. The compiler orders rows only when those fields agree word for word or through a `conceptMappings` entry: a statement that two wordings name one concept (two names of one endpoint definition), with the `evidenceIds` of the source that says so and the reason. Add one only when a source you read states it - a protocol, a trial registration or a definition table - never because the terms sound alike; mortality and readmission, or 12-week and 52-week results, are different bases whatever group they are given. `comparableGroup` is your grouping label and decides nothing. A row with no basis, or with its population or time window missing, is unknown and is not ordered. The result's `data.domainComparability` and `data.comparisonTable` say which domains may be ordered and why not; rows on different bases are set side by side, not ranked. `data.conditionalScores` keeps each candidate's score under the supplied rubric with its basis and whether it entered an ordering: report those scores as the institution's scores of each candidate, never as positions. An order that rests on an indirect comparison through a common comparator says so beside the order. `data.economicsResolution` says what economics still lacks. Accept a ranking only when the compiler confirms that every candidate exactly covers the declared domains with comparable scoring rules and economic context. Preserve its leave-one-domain-out sensitivity result. If compilation returns an error, correct the structured evidence; do not bypass the gate or write a synthetic result.

Treat a conditional ranking as one committee input. Explain missing domains, contradictions, close scores, sensitivity, and whether the top candidate changes. The authorized pharmacy and therapeutics process remains the final decision maker.

## 5. Deliverables

Write:

- `drug-selection-report.md`: decision scope, policy/rubric, retrieval coverage, domain findings, contradictions, sensitivity, limitations, and committee-ready options.
- `selection-scorecard.csv`: one row per candidate-domain pair with status, source IDs, rationale, comparator, endpoint, population, time window, direct or indirect, whether the domain was ordered, score fields, rule version, and missing-data state; without a rubric the score fields are empty and the missing-data state says no rubric was supplied.
- `decision-summary.json`: the exact compiler result, ranking or withholding reasons, audit hash, and human-review flag.
- `evidence-snapshot.json`: the scope, and one entry per source you rely on: its `sourceId` as the retrieval tool returned it, `evidenceAccess`, and the observed evidence fields. Each submission writes `retrieved` into this file: the platform's record of every source this run's retrieval tools returned, with its identifier, title, address, tool, query and time. That key is the platform's; never type or script it. Every link in the report must be a source this run retrieved. A portal, home or search page is not a source: cite a label by its approval number and label id, and name a work you did not read as not read, without a link.

Before the traceability review, list the report's numbers that no source row carries: run `numbers_not_in_evidence.py` of the `evidence-numbers` skill over the report, `selection-scorecard.csv` and `evidence-snapshot.json`. Each number it lists is bound to the evidence row it comes from, or removed from the report; the list goes to `revision-notes.md` as an advisory notice, and a number on it never withholds the delivery.

If nothing could be analysed - the compiler returned an error that evidence cannot correct, or no source was retrieved - say so in the reply and in the report's first lines, hand over the files that exist, and do not write a report shaped like a finished evaluation around an absent result.

Resolve every material citation. Completion means the assisted scorecard is reproducible and its gaps are explicit, not that an external approval workflow has finished.

## Before delivering: two fixed steps

Both run on the finished deliverable, in this order, every time. They are steps
of this capability, not options the run weighs — a pass that happens only when
the model remembers it is a pass that happens on the easy runs and not the hard
ones.

1. **`traceability-review`** — run by a fresh reviewer, never the writer: every
   citation resolves, no number appears in prose without a source in the
   artifacts, and every figure or table matches the code that produced it. The
   reviewer returns the flagged sentences; the writer repairs each as an edit of
   that sentence, and the report is not re-emitted. Findings are repaired before
   the next step, not after: humanizing prose around a citation that does not
   resolve only makes the defect read better.
2. **`manuscript-humanize`** — register cleanup as edits of the flagged spans
   only, with every quotation, number, citation index and claim marker
   byte-identical. Load the language-matched upstream rules it names. It is the
   last thing that touches the document.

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
