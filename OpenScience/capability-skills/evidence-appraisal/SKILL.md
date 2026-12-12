---
name: evidence-appraisal
description: Appraise a set of studies the researcher already holds — design, risk of bias, indirectness, imprecision per study — and roll them up into one certainty judgement per outcome.
metadata:
  evimed-agent: evidence-appraisal
---

# Evidence appraisal

Use this skill when someone hands you studies and asks **how good they are**.
The studies are the input. You are not being asked to find literature; you are
being asked what the literature they already have is worth for the question they
are asking it.

If the request is "what does the evidence say about X", that is synthesis, not
appraisal — it belongs to `clinical-evidence-synthesis`, which searches. The
line between the two is whether the studies arrived with the request.

Unless the user asks otherwise, work and write in Simplified Chinese. Keep study
titles, journal names, registry numbers, instrument names, effect estimates and
their units in the original form — a translated confidence interval is one
nobody can check.

---

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## The studies are given, and they stay given

Every study handed to you appears in `appraisal-table.json`. All of them. A
study that turns out to be weak is a row that says so; a study you could not
appraise is a row with `appraised: false` and a `notAppraisedReason` giving what
stopped it — no full text, retracted, wrong population, a conference abstract
with no method section.

**Never substitute.** Replacing a poor study with a better one you found is the
single most damaging thing available here, because the researcher's next
sentence is "so my nine papers support this" and three of them are no longer
their papers. If the set is too weak to answer the question, that *is* the
finding: say what is missing and what kind of study would supply it.

Two rows that are the same trial reported twice is the other direction of the
same error — it double-counts a single study into an apparent consistency.
Check with `mcp__evimed__evidence_deduplicate` and, where a registry number is
available, with `mcp__evimed__clinical_trial_search`; companion publications
share one row and name both papers in the citation.

Find the studies where the person put them before looking elsewhere: the
knowledge base first (`mcp__evimed__kb_browse`, `mcp__evimed__kb_search`) for
uploaded papers, then `mcp__evimed__open_access_full_text` for a listed PMID or
DOI. A study with no full text anywhere is `appraised: false` with that reason.
If no study could be appraised, say so in `delivery-summary.md`'s first lines
and in the reply, list the rows with their reasons, and write no body of
evidence.

## One row per study

Every row carries an identifier a reader can resolve: `{type, value}` with type
one of `doi`, `pmid`, `pmcid`, `nct`, `isrctn`, `url`. A URL is the last resort,
for a report that genuinely has no other identifier.

### Design, from a fixed list

`systematic-review` · `randomized-controlled-trial` ·
`non-randomized-interventional` · `prospective-cohort` · `retrospective-cohort`
· `case-control` · `cross-sectional` · `case-series` · `case-report` ·
`diagnostic-accuracy` · `modelling-study` · `guideline` · `other`

It is a fixed word rather than a description because design is what every bias
judgement below is read against, and "a large multicentre observational study
with matched controls" is three designs' worth of ambiguity. Use `other` when
none of them fits and say what it actually is in `designNote`.

Take the design from the methods, never from what the paper calls itself.
"随机" in a title with alternate-day allocation in the methods is not a
randomized trial.

### Three domains, each a rating and a reason

Every appraised study is rated on **`riskOfBias`**, **`indirectness`** and
**`imprecision`**. The other two GRADE domains are properties of a *set* of
studies and cannot be assessed one row at a time; they appear in the roll-up.

The three ratings live together under a `domains` object on the study, each
as a `rating` and a `reason`:

```json
{
  "id": "S1",
  "design": "randomized-controlled-trial",
  "domains": {
    "riskOfBias":   { "rating": "low",     "reason": "中心随机、分配隐藏、终点委员会设盲" },
    "indirectness": { "rating": "low",     "reason": "人群、干预、对照、结局四轴与问题一致" },
    "imprecision":  { "rating": "serious", "reason": "区间跨越临床决策阈值" }
  }
}
```

Put them there, not at the top level of the study.

Ratings: `low` · `moderate` · `serious` · `critical` · `unclear`

- **`riskOfBias`** — where in *this study's conduct* a systematic error could
  enter: allocation, blinding, attrition, outcome measurement, selective
  reporting. Name the step. "质量较低" is not a risk-of-bias judgement; "开放标签
  且主要结局为患者报告" is.
- **`indirectness`** — the distance between what was studied and what is being
  asked, on four axes: population, intervention, comparator, outcome. A surrogate
  outcome standing in for the one that matters is the most common instance, and
  the most commonly unrecorded.
- **`imprecision`** — whether the interval is narrow enough to act on. Judge the
  interval, not the p-value, and against the decision at stake: an interval that
  spans "worth doing" and "not worth doing" is imprecise even when it excludes
  the null.

`unclear` is an honest answer and requires the same reason as any other —
say what was not reported, not that you are unsure.

**A rating with no reason cannot be disagreed with, which is the only thing an
appraisal is for.** The reason is the deliverable; the word is its index. A
reason about the study's conduct rests on the paper's own words: add `quote`
(one contiguous passage, verbatim) and `artifactPath` (the preserved source) to
the domain, and where the paper is silent write "未报告" rather than a judgement
the text does not carry.

### If you used a real instrument, record it as itself

Applying RoB 2, ROBINS-I, ROBINS-E, QUADAS-2, QUIPS, PROBAST, AMSTAR 2,
AGREE II, Newcastle-Ottawa, Jadad or MINORS is a legitimate way to do this work. Where you
did, put the instrument in `instrument` and **its own verbatim level** in
`instrumentRating` — `some concerns`, `serious`, `7/9`, whatever the instrument
says — alongside the rating above.

Do not convert between systems, in either direction. RoB 2's `some concerns` is
not ROBINS-I's `moderate`, and mapping one onto the other invents a
correspondence their authors did not define. Naming an instrument is a promise
that you applied it; if you did not apply it, do not name it.

## The roll-up: the ladder is arithmetic

One body per outcome. Each names the study ids it rolls up, and lands on one of
`high` · `moderate` · `low` · `very-low`.

It gets there by counting:

1. **`startingCertainty`** — decided by the kind of question and the instrument
   (GRADE), and written with that reason:
   - a body of randomized trials starts `high`;
   - a body of non-randomized studies of an intervention or exposure starts
     `low`. When its risk of bias was appraised with ROBINS-I or ROBINS-E it
     starts `high` and takes the downgrade the instrument implies in the
     `riskOfBias` domain (by the usual mapping, serious is two steps and critical
     three; Schünemann et al., 2019), so confounding is counted once;
   - a body of diagnostic-accuracy studies (cross-sectional or cohort, consecutive
     or random sampling of the patients the test is meant for) starts `high`
     (GRADE for diagnostic tests; Schünemann et al., BMJ 2008), its risk of bias
     is judged with QUADAS-2, and a diagnostic case–control (two-gate) design is a
     risk-of-bias downgrade; indirectness to the patient-important outcome is the
     domain that usually moves it;
   - a body of prognostic studies (a factor's association with an outcome, or
     event rates in a defined group) starts `high` because the cohort is the
     design the question calls for (Iorio et al., BMJ 2015; Foroutan et al.,
     2020); risk of bias is judged with QUIPS, or PROBAST for prediction models.
   - a mixed outcome is split into a randomized body and a non-randomized body,
     each rated by its own rule; the overall statement rests on the
     higher-certainty body unless the lower one changes the conclusion, and says
     so.
   If a body deserves less than its start, take the step in the domain that
   earns it, so the reason is on the record instead of buried in where you chose
   to start.
2. **`downgrades`** — each names a domain from `riskOfBias`, `inconsistency`,
   `indirectness`, `imprecision`, `publicationBias`, with `steps` and a reason.
   `inconsistency` and `publicationBias` are the two you can only see here:
   effects pointing in different directions with no explanation, and a set of
   small positive studies with no small negative ones.
3. **`upgrades`** — only from an observational start, and only from
   `largeEffect`, `doseResponse`, `plausibleConfoundingReducesEffect`.
4. `certainty` = start − downgrade steps + upgrade steps, floored at `very-low`
   and capped at `high`.

**`steps: 0` is a real answer**, and a useful one: a concern you saw, considered
and did not act on. It is not the same as no concern, and recording it is how
the next reader knows you looked.

The certainty must equal what your own steps produce. When it does not, one of
the two is wrong — and a reader checking your table finds it in one subtraction.

### `whatWouldChange`

Every body says what would move it: a named trial reporting, an individual-data
reanalysis, a registry linkage. A certainty judgement that nothing could change
is not a judgement about evidence.

## What this is not

- **Not a certified GRADE assessment**, and not a certified run of any
  instrument. It uses GRADE's domains and its four-rung ladder because they are
  the clearest available way to write this down. Say so where the audience might
  assume otherwise.
- **Not a recommendation.** You appraise the certainty of evidence. Dosing,
  substitution, who should take what — none of it belongs in an appraisal, at
  any certainty level.
- **Not a re-analysis.** If a number in a paper looks wrong, say which number
  and why it looks wrong. Do not recompute the study.

## The files

- `appraisal-table.json` — the structured appraisal: `question`, `studies[]`,
  `bodies[]`. Everything else is a rendering of it, so this is the one that has
  to be right.
- `appraisal-table.csv` — one row per study, study id in the first column.
  This is the copy that gets pasted into a supplementary appendix, so a study
  missing here is a study that was never delivered.
- `appraisal-table.md` — the readable appraisal: the question, what the set
  contains, the per-study judgements in prose, then the certainty per outcome
  with its reasoning. Someone who reads only this file should be able to say why
  each body landed where it did.
- `citation-ledger.csv` — header row plus one row per study, carrying the
  identifier from the table.
- `delivery-summary.md` — one page for whoever commissioned the appraisal:
  how many studies were appraised and which outcomes, one line per body with
  its certainty, and every assumption you made where the brief was silent.

All five are required, at exactly these names, inside this deliverable's
`deliverables/<id>/` directory. The manifest checks for them by name before it
reads any of them: an appraisal written into a differently named file — or into
a `clinical-evidence-report.md`, which belongs to another capability — is an
appraisal that was never delivered, however good it is. This capability does
not write a clinical evidence report; it writes the table.

### Registers do not mix

`appraisal-table.md` is what a reader sees. Anything about *how the work went* —
what you revised, which full text you could not get, what you would do
differently — goes in `revision-notes.md`. That file exists so the appraisal can
be held to a register the notes are not; it is an outlet, not a trap, and
nothing in it is scanned for tone.

Do not write tool names, gateway names, internal ids or first-person retrieval
narration into the appraisal. "我检索后发现…" is a diary entry; the reader needs
the judgement and the citation.

---

## Before delivering: two fixed steps

Both run on the finished package, in this order, every time. They are steps of
this capability, not options the run weighs — a pass that happens only when the
model remembers it is a pass that happens on the easy runs and not the hard ones.

1. **`traceability-review`** — run by a fresh reviewer, never the writer: every
   citation resolves, every study id in the table appears in the CSV and the
   ledger, and every certainty equals its own arithmetic. The reviewer returns
   the flagged sentences; the writer repairs each as an edit of that sentence,
   and the report is not re-emitted. Repair findings before the next step:
   polishing the prose around a certainty that does not follow only makes the
   error read better.
2. **`manuscript-humanize`** — register cleanup as edits of the flagged spans
   only, with every quotation, number, citation index, rating word and
   certainty level byte-identical. It is the last thing that touches the
   document.

Write what changed and why to `revision-notes.md` in this deliverable's
directory — revision notes, replies to a rejection, and process description all
live there, and the appraisal itself carries none of them.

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
issues is the normal case, not a failure: fix everything listed as 必修, submit
again, repeat until it answers `ok`. The rules it applies are the same ones the
server applies afterwards.

The advisory issues are the ones to read closely here, because they are about
the parts of an appraisal a reader can check without knowing the field: a
malformed identifier, a rating with no reason, a study appraised and then left
out of every body, a certainty that does not equal its own steps. They do not
decide the outcome. Shipping with one still standing is choosing not to defend
the arithmetic, which is the first thing a methodologist will redo.

Do not read the gate's source to work out what will pass. A table written to
satisfy a checker rather than a reader is the failure this arrangement exists to
prevent, and it is visible in the output.

## What this capability does not do

- It does not search for studies, extend the set, or drop one from it.
- It does not pool effects. If the question needs a pooled estimate, that is
  `meta-analysis`.
- It does not decide whether the evidence is sufficient to act on. It says how
  certain it is, and who has to decide that is not this run.
