---
name: research-grant-development
description: Turn a funding call and a research direction into specific aims, a proposal outline, a milestone table and a reviewer-oriented audit, with every stated call requirement quoted from the call itself.
metadata:
  evimed-agent: research-grant-development
---

# Research grant development

Use this when someone has a funding call and a direction, and needs the
proposal's skeleton: aims, approach, milestones, and an honest self-audit
against the review criteria.

Unless asked otherwise, work and write in Simplified Chinese. Keep the funder's
own terms, mechanism codes, deadlines and criterion names in their original
form — a translated criterion name is one a reviewer cannot find.

---

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## Identify the requested product

For a compliance review or a submission package, verify the funder, programme,
year and version against the actual call. If the call is missing, ask once for
the guide or its link. Leave compliance unassessed until it is available.
For exploratory aims or a concept outline, proceed on stated assumptions.
Keep those assumptions separate from requirements. Without a call, record
`callDocumentPath: null` and an empty `requirements` list if producing files.
Say which decisions still depend on the call.

For a supplied call, first extract the funder, mechanism, scope, eligibility,
page limits, review criteria, deadline, budget rules and required attachments.
Keep the funder's words, your interpretation and your recommendations in
separate columns. Preserve the distinction between an option and an obligation.
Check that line items sum to the stated budget and each milestone has the
inputs it needs by its date.

`call-requirements.json` names the call file it was read from
(`callDocumentPath`) and each entry carries an `id`, what it requires, and a
`sourceQuote` — the words from the call it was read out of. Locate each quote in
the call file with `mcp__evimed__locate_quote`; an entry whose quote is not found
is corrected from the file or marked as not located:

```json
{
  "requirements": [
    { "id": "R-01", "kind": "review-criterion", "requires": "创新性单独评分，占 30%",
      "sourceQuote": "评审指标：科学价值 30%、创新性 30%、可行性 25%、团队 15%" }
  ]
}
```

Quote the complete governing clause, including its scoping question, conditions
and exceptions, in excerpts, ledgers and requirements; what an entry `requires`
is no more than its full quote says, never broader or stripped of provisos.

The quote is not bureaucracy. **A rule invented, half-remembered, or carried
over from a different call has no quote to give** — and that is the single most
common way a proposal is built against requirements the funder never stated.
Check [eligibility, counting limits, attachments, responsibilities and budget authority](references/call-rules.md).
Keep unsupported rules unverified. Use stated assumptions only for planning.

## Then the aims

Before fixing the aims, call `mcp__evimed__research_knowledge_search`
for open problems and design pitfalls. Cite relevant archive matches with study family
counts and links to the quoted sources. Report an empty result or unavailable archive explicitly.

Use the funder's own structure and names. When the call or the mechanism
prescribes a section template (for the NSFC, 立项依据, 研究内容, 研究方案,
研究基础 and so on), `proposal-outline.md` follows that template section by
section and `specific-aims.md` names its parts as the funder does; the generic
parts below are the content to put into those sections, not a second layout. When
the call prescribes none, use the generic order below.

One sentence for the problem. An evidence-backed gap. A central premise. An
overall objective. Two to four aims, each with:

hypothesis or objective · rationale · design · measurable outcome · success
criterion · alternative strategy · contribution

Design aims to stand alone unless the mechanism explicitly funds a sequential
programme. Test [aim dependencies](references/call-rules.md) before claiming independence.
For comparative thresholds, noninferiority or equivalence criteria and inconclusive
results, check [comparative and noninferiority interpretation](../evidence-numbers/references/comparisons.md).

## Approach, and the three things not to invent

Population, data, methods, sample-size rationale, reproducibility, ethics,
personnel, dependencies, risk controls. Budget and timeline follow the actual
work.

Three things are never invented, and each is what an experienced reviewer probes
first:

- **Preliminary results you do not have.** State what is preliminary, what is
  published, and what is proposed. What only the applicant can supply (their
  own preliminary data, team, facilities) is written as 〔待补：<what>〕 for them
  to fill in.
- **Institutional resources you have not confirmed.** A core facility, a cohort,
  a device, a collaborator's commitment.
- **A funding rule from another call.** See above.

Where one of these is genuinely unknown, write the assumption into the audit and
carry it as an open risk. **An unresolved feasibility risk that survives into
the audit is worth more than one that quietly disappears** — the second is the
version that surfaces during review instead.

Every sample size, power or detectable-effect figure the proposal states comes
from `mcp__evimed__research_calculate` (the `design.` methods) with its inputs
written beside it; where that tool does not cover the design, the proposal gives
no number and names the inputs a calculation needs.

Compare a required sample size to a site's confirmed eligible accrual, data
coverage and enrollment period before calling the study feasible or infeasible;
without those denominators, label feasibility unknown and specify what must be
verified. Apply the same qualification in the final reply. Label illustrative
power calculations with their design, outcome, assumptions and uncertainty: a
binary event-risk calculation is not power for a person-time rate, clustered
trial or interrupted time series. Do not transfer its numerical conclusion to a
different design without the required parameters and calculation.

## The designed study's reporting checklist

When the plan declared the type of the one study the proposal designs — a
randomised trial, a prediction model, a systematic review, a Mendelian
randomisation study — and that type has a reporting guideline, the delegation
message names it and its item table, and the package carries the completed
checklist, `reporting-checklist.md`, by the `reporting-guidelines` method.

It is the checklist the finished study will be reported against, so the design
has to make its items answerable. Map each design item — randomisation,
allocation concealment, blinding, outcomes, sample size, analysis — to where
the proposal specifies it (研究方案 › 随机化), and mark the results items
「未报告：方案阶段，结果待试验完成后报告」. A design item the proposal cannot
answer yet is an open risk in `grant-audit.md`, not a row left blank.

## The files, at their names

The manifest checks the package by file name before it reads a line, so the
aims and the approach above have to land in the files it looks for:

- `call-requirements.json` — every stated requirement of the call, quoted.
- `specific-aims.md` — the aims page (the funder's term for it): problem, gap,
  premise, objective, and the two to four aims with the seven parts each aim
  carries.
- `proposal-outline.md` — the approach: population, data, methods, sample size
  rationale, reproducibility, ethics, personnel, dependencies, risk controls,
  budget and timeline, with the three things never invented marked as
  preliminary, published or proposed.
- `milestones.csv` and `grant-audit.md` — as described below.
- `citation-ledger.csv` — one row per cited source.
- `delivery-summary.md` — one page: which call, which direction, what the
  package contains, and every assumption made where the call was silent.

All of them are required, inside this deliverable's `deliverables/<id>/`
directory. A proposal written into one long file, however complete, is a
proposal the gate cannot find.

## milestones.csv

Columns `milestone,date,outcome,owner`, one row per milestone. A milestone with
no date is a plan item; one with no measurable outcome is a wish. Both are
rejected.

## grant-audit.md

Map **every** requirement id from `call-requirements.json` to where the proposal
answers it. Name the id literally — the contract checks coverage by id, and it
checks it because an audit that covers the three easy criteria reads exactly
like one that covers all nine.

Where a requirement is unmet, say so and say what compliant change would meet
it — never advise a workaround to evade a rule or cap. An audit is useful in
proportion to what it admits.

---

## Before delivering: two passes, applied as edits

Both run once on the finished package, in this order. Each returns a list of
flagged sentences, and each flagged sentence is changed in place with the edit
tool: the files are not written out again, because re-emitting a whole proposal
loses content and costs minutes. The reviewer is a fresh context, never the
writer.

1. **`traceability-review`** — flags every sentence whose citation does not
   resolve, whose number has no source in the artifacts, or whose requirement
   quote does not match the call text. Repair those sentences before the next
   pass.
2. **`manuscript-humanize`** — flags the sentences that read as machine-written
   and rewrites only those, with every quotation, number, citation index and
   claim marker byte-identical. It is the last thing that touches the document.

Write what changed and why to `revision-notes.md` in this deliverable's
directory — revision notes, replies to a rejection, and process description all
live there, and the proposal itself carries none of them.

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

## Then submit

```
evimed_submit_deliverable{deliverableId: "<your deliverable id>"}
```

It answers with the verdict, in place. A first submission that comes back with
issues is the normal case: fix everything listed as 必修, submit again, repeat
until `ok`. The rules it applies are the same ones the server applies afterwards.

The advisory issues are about the two things a reviewer cannot recover for
themselves: a requirement with no quote, and a requirement the audit skipped.
They do not decide the outcome. Shipping with either still standing is choosing
not to defend the part of the proposal that gets read first.
