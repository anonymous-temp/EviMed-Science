---
name: comprehensive-drug-evaluation
description: Produce a traceable, domain-by-domain medicine evaluation using EviMed evidence without automatically converting study design, certainty, or scores into a recommendation.
---

# Comprehensive Drug Evaluation

Use this workflow for a medicine and defined indication. It supports evidence review and institutional decision preparation; it is not a prescription, HTA ruling, reimbursement decision, or procurement authorization.

Unless the user requests another language, interact and write deliverables in Simplified Chinese. Preserve official medicine names, identifiers, source titles, currencies, and units when translation would reduce traceability.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## 1. Bind the question

Require medicine and indication. First call `mcp__evimed__comprehensive_drug_evaluation` with `action: requirements`. Ask once for the returned missing fields in one concise group. If the user does not provide them, continue retrieval but keep the affected dimensions unscored. Capture population, comparator, jurisdiction, care setting, outcomes, time horizon, decision date, and uploaded evidence when material. If the user requests a quantitative score, set `quantitativeScoringRequested: true` and collect the exact evaluation domains, item definitions, scales, weights, directions, missing-data rules, and versioned scoring policy. Normalize the medicine with `mcp__evimed__drug_term_normalize`. State unresolved scope gaps rather than silently broadening the question.

## 2. Retrieve and freeze evidence

Call `mcp__evimed__comprehensive_drug_evaluation` with `action: retrieve`. Use label, guideline, trial, literature, and active biomedical-source tools only to fill a declared gap or verify a material claim. Deduplicate records with `mcp__evimed__evidence_deduplicate`.

For labels, dose adjustments or costs, read [product evidence](../drug-selection/references/product-evidence.md).

Labels come from `mcp__evimed__drug_label_search`: search by the medicine's name and jurisdiction (for China it reads the EviMed label index), then read the label you rely on with its `labelId`, which preserves the text with its approval number. `mcp__evimed__biomedical_source_search` asks one catalogued `source` at a time; `dailymed` and `openfda` hold US labels and match a drug name, not a phrase such as "FARXIGA dapagliflozin tablets label".

For a material current approval, label, withdrawal or availability claim, compare the exact product and jurisdiction against subsequent regulator decisions and the latest available official label as of the decision date. A dated label or search result is not proof that it remains current; if verification is unavailable, retain it as dated evidence and state that present status is unconfirmed. Never infer product availability from another medicine’s label wording.

The optional `mcp__evimed__pharmacy_reference_search` tool may supply private
terminology, dose-risk, interaction, route, monitoring, or special-population
context. Treat every returned row as a hypothesis or institution-specific
decision-support reference, never as current label, guideline, pharmacopoeia,
HTA, efficacy, or safety evidence. Verify any material rule against a current
authoritative source and keep private rows labeled `user_provided_other`.

Preserve the exact query, source identifier, URL, jurisdiction, version/date, retrieval time, and observed fields. For every observed fact that carries a number, a label statement or a threshold, store in its snapshot entry the verbatim passage it rests on (`supportQuote`), copied from the text the tool returned and checked with `mcp__evimed__locate_quote`; a fact with no such passage is not stated as observed. Bibliographic metadata alone cannot establish study design, outcomes, effect size, certainty, or comparative benefit. The word "cohort" does not establish investigator-assigned treatment: call it interventional only when the preserved methods explicitly describe assignment; otherwise retain the reported cohort design and mark assignment as unknown. Read the abstract or full text required for every material conclusion. A source outage or empty retrieval is missing evidence, not evidence of no effect. Mark uploaded files as user-provided evidence.

For every `sourceInventory` item passed to the compiler, declare `evidenceAccess`
as `full_text`, `abstract`, `regulatory_record`, `registry_record`,
`bibliographic_only`, `user_provided_full_text`, or `user_provided_other`.
Never cite a `bibliographic_only` item in an observed domain assessment; it may
remain in the snapshot only as a retrieval lead. A label effective, revision,
or retrieval date is not the product's original authorization date. Describe
an unavailable jurisdiction as unavailable and do not invent an HTTP status.

Freeze the retrieval and provenance package in `evidence-snapshot.json` before assessment; the compiler input SHA-256 binds the structured assessment to the supplied inventory.

Trace the field's landmark trials before you assess: call `mcp__evimed__reference_list`
on the newest guideline and the newest systematic review you retrieved, and screen
the trials and reviews their reference lists name (`mcp__evimed__literature_search`
`pmids` for the abstracts). A trial known by an acronym is missed by keyword queries
and is named in every guideline's references; a guideline Europe PMC does not index
is read with `mcp__evimed__open_access_full_text` or `mcp__evimed__web_read` instead.

## 3. Assess domains without shortcuts

Assess `effectiveness`, `safety`, and `applicability` as mandatory core domains. Add `economics`, `hta`, `evidence_certainty`, `innovation`, `accessibility`, `suitability`, `equity`, or `other` only when supported and relevant. Each row must contain status, rationale, and `evidenceIds` that resolve to the snapshot.

The national guidance (药品临床综合评价管理指南, 2021) evaluates six dimensions, each recorded under the domain of the same name: `safety`, `effectiveness`, `economics`, `innovation`, `suitability` (适宜性) and `accessibility`. Report each of the six as assessed or as a named gap in the report, a gap and never a zero. `applicability` is how far the evidence applies to this population; 适宜性 is the medicine's technical suitability (dosage form, strength, storage, administration) and its suitability in use, recorded under the `suitability` domain (never under `other`: the coverage reads each dimension from its own domain).

Evaluate the body of evidence, not the highest single study. A trial stopped early for benefit, or one with few events, tends to overstate its effect (Bassler et al., JAMA 2010): name the early stop where a pivotal trial had one and take the confidence from it, never calling such an estimate precise or settled. Study design is only a starting point: do not call metadata a randomized trial, do not infer certainty from design alone, and do not map certainty directly to recommendation strength. Use `certainty: not_rated` unless a validated adapter or a user-supplied formal assessment provides a named framework, traceable full-text evidence, and explicit risk-of-bias, inconsistency, indirectness, imprecision, and publication-bias judgments. For a formal rating, send those as `certaintyOrigin`, `certaintyFramework`, `fullTextEvidenceIds`, `certaintyBasis`, and `certaintyJudgments`; a narrative impression or abstract-only review is not a formal certainty assessment.

Keep effectiveness, harms, applicability, certainty, economics/HTA, equity, values, and implementation separate. Resolve contradictions rather than averaging them away. Never invent an HTA conclusion, price, budget impact, cost-effectiveness result, composite score, threshold, or weight. Preserve currency, price date, jurisdiction, perspective, time horizon, discounting, and provenance when economics exist. A publication score is reproducible only for its reported product, regimen, price date, population, setting, rubric version, and evidence cutoff; use it as an external reference case, not a universal score.

Preserve subgroup denominators exactly. When a source reports a combined group
(for example, two adjacent age strata), never assign the combined percentage to
only one component subgroup. Reconcile the prose against the source table or
explicit stratum counts before writing the claim.

## 4. Compile deterministically

Call `mcp__evimed__comprehensive_drug_evaluation` with `action: compile`, `sourceInventory`, and all domain assessments. Preserve its core-domain coverage and audit hash. If quantitative scoring was requested, also supply the exact `evaluationDomains`, the rubric as data in `rubricDomains` (each domain's weight, scale and direction; a free-text `scoringRubric` alone is kept as a label and its completeness is reported as could-not-be-checked), `scoringPolicyVersion`, and item-derived score fields for every domain. Read `data.rubric.domainCompleteness` (which declared domains are unassessed and the weight share they carry), `data.missingGuidanceDimensions` (guidance dimensions with no evidence: named gaps in the report, never scores) and `data.economicsResolution` (what economics still lacks) from the result. Pass `decisionDate`, and `economicContext.priceSupersededOn` when a later decision ended the price: a price dated after the decision date or superseded by then leaves economics unresolved. The compiler computes a weighted normalized score only when the declared domains are complete, all rules use the supplied version, every value is finite and in range, and any economic context is complete. Otherwise it withholds the score and lists the reasons; missing evidence is never zero. A domain that is missing or lacks its inputs (economics without a price date, a currency or a perspective) is never dropped from `evaluationDomains` or `rubricDomains` to obtain a score over the rest: that would reweight the remaining domains silently. Report the withheld score with its reasons and the domain-by-domain result. Only when the person gives a new rubric that leaves the domain out, compile again under a new `scoringPolicyVersion` and report both: the original rubric's withheld score with its reasons, and the new rubric's score named as that rubric's. If compilation returns an error, correct the evidence rows; do not bypass the gate. A computed score never determines recommendation strength automatically. A figure derived from observed numbers (a number needed to treat, a risk under a rate or hazard ratio, an ICER and its direction) is computed by `derived_calc.py` of the `evidence-numbers` skill and carries the result with the assumptions it prints; a pooled estimate comes from `mcp__evimed__research_calculate`. Where no tool computes the figure it is not stated, and the report says why.

The final narrative may describe benefit-harm and decision considerations, but must label uncertainty and leave clinical, HTA, reimbursement, and procurement conclusions to qualified reviewers.

## 5. Deliverables

Write:

- `comprehensive-evaluation-report.md`: question, methods, source coverage, domain findings, certainty basis, contradictions, applicability, economics/HTA limits, and reviewer considerations.
- `evidence-table.csv`: one traceable row per source-domain link with observed findings and limitations.
- `evaluation-summary.json`: the exact compiler result, domain coverage, audit hash, and human-review flag.
- `evidence-snapshot.json`: the scope, and one entry per source you rely on: its `sourceId` as the retrieval tool returned it, `evidenceAccess`, and the fields you observed. Each submission writes `retrieved` into this file: the platform's record of every source this run's retrieval tools returned, with its identifier, title, address, tool, query and time. That key is the platform's; never type or script it. Every link in the report must be a source this run retrieved. A portal, home or search page is not a source: cite a label by its approval number and label id, and name a work you did not read as not read, without a link.

Before the traceability review, list the report's numbers that no source row carries: run `numbers_not_in_evidence.py` of the `evidence-numbers` skill over the report, `evidence-table.csv` and `evidence-snapshot.json`. Each number it lists is bound to the evidence row it comes from, or removed from the report; the list goes to `revision-notes.md` as an advisory notice, and a number on it never withholds the delivery.

If nothing could be analysed - the compiler returned an error that evidence cannot correct, or no source was retrieved - say so in the reply and in the report's first lines, hand over the files that exist, and do not write a report shaped like a finished evaluation around an absent result.

Resolve every material citation. Completion means the assisted evidence and domain-assessment package is reproducible, not that an external approval workflow has finished.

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
