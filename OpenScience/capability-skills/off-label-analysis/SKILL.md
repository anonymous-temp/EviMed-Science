---
name: off-label-analysis
description: Compare a proposed medicine use with current jurisdiction-specific label evidence and separately synthesize evidence support without pretending to authorize use.
---

# Off-label Use Analysis

Use this workflow to assist item-level assessment of a proposed indication, population, dose, route, frequency, duration, or formulation. Workflow approval and organizational sign-off are out of scope; do not claim that the assisted assessment authorizes use.

Unless the user requests another language, interact and write deliverables in Simplified Chinese. Preserve official label terms, product names, identifiers, source titles, and dose units when translation would reduce traceability.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## 1. Bind the exact proposed use

Require the drug and proposed indication. First call `mcp__evimed__offlabel_evidence_packet` with `action: requirements`. Ask once for the returned missing fields in one concise group. If the user does not provide them, continue retrieval but preserve every unresolved field as a gap and withhold the affected comparison or score. Capture the exact product, population, dose, route, frequency, duration, formulation, jurisdiction, and decision date. Normalize the medicine with `mcp__evimed__drug_term_normalize`.

Jurisdiction is a classification boundary. If it is missing, record the gap and do not classify the use as label-concordant. Never substitute an FDA label for China, EMA, PMDA, or another jurisdiction. One compile classifies against one target jurisdiction. Each `labelComparisons` row carries the jurisdiction of the label it read: only rows of the target jurisdiction decide the classification. Another country's label may be compared in a row of its own for reference and enters the evidence support as `origin_country_label`; it never stands in for the target jurisdiction's label, and when only a foreign label was read the report says the local label was not compared, not that the use is unapproved locally. A question across several jurisdictions is one compile per target jurisdiction.

## 2. Retrieve and freeze evidence

Call `mcp__evimed__offlabel_evidence_packet` with `action: retrieve`. Verify the exact current official product label with `mcp__evimed__drug_label_search`. Use the EviMed NMPA candidate first for a China question, then verify product, approval number, revision date, and currentness. If an exact institutional copy is material but EviMed does not return it, ask once for the current institution label or uploaded file and preserve the gap if it is not supplied. An institutional copy is local evidence and must not be presented as proof of the current NMPA record. If the product originated in another jurisdiction, retrieve that origin-country label separately as evidence support; it must never replace the target-jurisdiction label classification. Use guidelines, trials, literature, and active catalogued biomedical sources only for separate evidence-support questions.

For a material current approval, label, withdrawal or availability claim, compare the exact product and jurisdiction against subsequent regulator decisions and the latest available official label as of the decision date. A dated label or search result is not proof that it remains current; if verification is unavailable, retain it as dated evidence and state that present status is unconfirmed. Never infer product availability from another medicine’s label wording.

The optional `mcp__evimed__pharmacy_reference_search` tool can help normalize private
names, routes, frequencies, dose-risk rules, interactions, or special-population
screening terms. Its output cannot establish target-jurisdiction label status,
approval, legality, or evidence support. Verify material rows against the exact
current product label, current guideline or pharmacopoeia, and approved local
policy, and retain their private provenance.

Preserve source identifier, URL, jurisdiction, product scope, version/effective date, retrieval time, exact query, and retrieved label text. For every observed fact that carries a number, a label statement or a threshold, store in its snapshot entry the verbatim passage it rests on (`supportQuote`), copied from the text the tool returned and checked with `mcp__evimed__locate_quote`; a fact with no such passage is not stated as observed. A missing label, empty search, connector error, or truncated section is `unclear`, never `match`, `mismatch`, approval, or non-approval. Bibliographic search results are metadata unless evidence content is explicitly present; metadata does not establish design, efficacy, dose support, or certainty. Read the evidence content required for material conclusions.

Deduplicate records and freeze the source and query package in `evidence-snapshot.json` before assessment; the compiler input SHA-256 binds the structured assessment to the supplied inventory. Mark uploaded files as user-provided evidence. If a material licensed source such as Micromedex is unavailable, ask once for a user-provided excerpt or export and record the gap when it is not supplied. Never infer a licensed-database rating from public literature.

Trace the field's landmark trials before you assess: call `mcp__evimed__reference_list`
on the newest guideline and the newest systematic review you retrieved, and screen
the trials and reviews their reference lists name (`mcp__evimed__literature_search`
`pmids` for the abstracts). A trial known by an acronym is missed by keyword queries
and is named in every guideline's references; a guideline Europe PMC does not index
is read with `mcp__evimed__open_access_full_text` or `mcp__evimed__web_read` instead.

## 3. Compare label dimensions

Compare `indication`, `population`, `dose`, `route`, `frequency`, `duration`, and `formulation` independently when supplied. For each dimension use only `match`, `mismatch`, `unclear`, or `not_assessed`, with a rationale and exact label `evidenceIds`. Do not infer a label mismatch from guidelines or literature. Give every row its `labelCoverage`: `complete` when the label sections the axis rests on were read in full, `partial` when pages or sections are missing or truncated, `not_retrieved` when the label could not be read (the row is then `unclear`). A mismatch counts towards the classification only on a complete read; on a partial or unstated read the compiler lists it as unconfirmed, because a missing page or a failed retrieval cannot show that the label lacks the use. When label versions or products differ, give each read its own row with its `labelVersion` (and `product`). Rows that disagree are a conflict: report them side by side, each with its quoted passage, and draw no label status for that axis. When a regulator record establishes which version is current, compile with the current version's rows and keep older versions in the evidence table as dated history. Every label axis needs a comparison row: an axis with none is uncertain, and `not_assessed` is a stated exclusion that the result lists in `declaredNotAssessedDimensions` (never for the indication), so name it in the report.

For dosing and schedule dimensions (`dose`, `frequency`, `route`, `duration`), extract the ordered regimen and every relevant label regimen as structured values with verbatim `sourceQuote`s (checked with `mcp__evimed__locate_quote`) and run `python3 scripts/compare_regimen.py --input regimen-input.json --output regimen-comparison.json` (read `references/regimen-comparison.md` for the schema, units, conditions, and mapping rules). Take the `dose`, `frequency`, `route`, and `duration` verdicts for `labelComparisons` from the comparator's output rather than mental arithmetic; a daily amount within the label's range never establishes a `frequency` match when the schedule differs, and missing or unconvertible values stay `unclear`.

Call `mcp__evimed__offlabel_evidence_packet` with `action: compile`, `sourceInventory`, and `labelComparisons`. If it returns an error, correct the structured evidence; do not default to compliant or off-label. `potentially_off_label` is a preliminary label comparison, not a conclusion that use is illegal, unsupported, or clinically inappropriate.

Assess evidence support separately by available type: origin-country label, evidence database, clinical guideline, systematic review, randomized trial, nonrandomized study, case report/series, and reference work. Submit one `evidenceSupportAssessments` row per assessed type. Use `supports`, `mixed`, `does_not_support`, `unclear`, `not_found`, or `not_assessed`; never turn an unavailable type into a zero score. Preserve observed external ratings without converting between systems. When no licensed rating is supplied, state the support of each type with one in-house scheme and label it as such: the highest level of evidence among the studies read (Oxford CEBM Levels of Evidence, 2011) and, where full text was read, the GRADE certainty with its domains named. An external rating stays in its own field and is never merged with the in-house level; no level or certainty wording appears in the report that this scheme did not produce. When formally appraising evidence, use the method required by the supplied rubric or source type, such as AGREE II, AMSTAR 2, RoB 2, ROBINS-I, Jadad, MINORS, or Newcastle-Ottawa, and record both the appraisal tool and its observed rating. The compiler records type-level support but intentionally does not manufacture an overall evidence grade. For whom a guideline recommends the use, read [guideline coverage](references/guideline-coverage.md).

## 4. Keep four conclusions independent

Report four separate axes:

1. Regulatory label status for the exact product and jurisdiction.
2. Strength and directness of supporting evidence.
3. Clinical appropriateness for the defined patient and alternatives.
4. Workflow authorization: explicitly out of scope for this scoring agent.

A search that did not find an eligible trial does not prove no trial exists. State the searched sources, query and date and say that no eligible result was found within that scope; never convert an incomplete search into a categorical absence claim. A different brand or device is a distinct regulatory product, but do not infer universal non-interchangeability or dose equivalence without the relevant product-specific evidence and policy.

Literature support does not change label status. Label mismatch does not prove ineffectiveness. Evidence presence does not prove benefit, and study counts never substitute for outcome appraisal. Do not infer regulatory approval, legality, reimbursement, or clinical appropriateness from literature support.

## 5. Deliverables

Write:

- `off-label-report.md`: exact question, label comparison, evidence synthesis, alternatives, patient risks, four-axis conclusions, gaps, and required reviews.
- `evidence-table.csv`: one row per observed source or label dimension with source ID, jurisdiction, product/version, evidence role, findings, and limitations.
- `assessment-result.json`: the exact compiler result, classification, mismatch/uncertain/conflicting/unconfirmed dimensions, the axes compared only on another jurisdiction's label, audit hash, and human-review flag.
- `evidence-snapshot.json`: the scope, and one entry per source you rely on: its `sourceId` as the retrieval tool returned it, `evidenceAccess`, and the fields you observed. Each submission writes `retrieved` into this file: the platform's record of every source this run's retrieval tools returned, with its identifier, title, address, tool, query and time. That key is the platform's; never type or script it. Every link in the report must be a source this run retrieved. A portal, home or search page is not a source: cite a label by its approval number and label id, and name a work you did not read as not read, without a link.
- `regimen-comparison.json`: when dosing or schedule dimensions are compared, the work file produced by `scripts/compare_regimen.py` carrying the structured inputs, unit/schedule arithmetic, label source quotes, and dimension verdicts used to populate `labelComparisons`.

A figure derived from observed numbers (a number needed to treat, a risk under a rate or hazard ratio, an ICER and its direction) is computed by `derived_calc.py` of the `evidence-numbers` skill and carries the result with the assumptions it prints; a pooled estimate comes from `mcp__evimed__research_calculate`. Where no tool computes the figure it is not stated, and the report says why.

Before the traceability review, list the report's numbers that no source row carries: run `numbers_not_in_evidence.py` of the `evidence-numbers` skill over the report, `evidence-table.csv` and `evidence-snapshot.json`. Each number it lists is bound to the evidence row it comes from, or removed from the report; the list goes to `revision-notes.md` as an advisory notice, and a number on it never withholds the delivery.

If nothing could be analysed - the compiler returned an error that evidence cannot correct, or no source was retrieved - say so in the reply and in the report's first lines, hand over the files that exist, and do not write a report shaped like a finished evaluation around an absent result.

Resolve every material citation. Completion means the assisted evidence and score package is reproducible; it does not mean an organizational workflow has approved it.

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
