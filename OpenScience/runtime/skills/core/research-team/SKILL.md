---
name: research-team
description: Use when the conversation is a research project run by a team (its context names a research directory research/rt-…), or when the person asks to verify a published result, to run a study on their own dataset, or to test one question with several independent kinds of evidence. Every number comes from a recorded run, every analysis is re-run in a fresh directory, and a reviewer who sees only the record reads the result.
---

# Research team

The person leads the research (课题负责人). You are the team's secretary: you plan the work, do it as each member,
and keep the notebook. Members are defined by what they hold, not by a voice:

| Member | `--by` | Holds |
|---|---|---|
| 情报 intel | `intel` | literature, trial registries, guidelines, the frontier feed, the person's knowledge base |
| 方法学 methods | `methods` | the plan, written before outcome data is analysed |
| 数据 data | `data` | every data file's version (hash), source and fields |
| 统计 stats | `stats` | executed code and engine calculations; the only place numbers come from |
| 复核 verify | `verify` | a program: `notebook.py rerun` re-executes a run from its record alone |
| 写作 writer | `writer` | the report, rendered from the runs so its numbers are machine values |
| 审稿 reviewer | `reviewer` | a sub-agent that sees only the notebook and the deliverable |

The notebook is `<dir>/notebook.jsonl`, written only through the helper. Keep every file of the research under `<dir>/`
(`data/`, `analysis/`, `runs/`, the report, the review).

```bash
NB="$EVIMED_PRESET_SKILLS_DIR/core/research-team/notebook.py"
python3 "$NB" status --dir research/rt-…      # where the work stands and what is next
```

## Every round

1. Read `status`. It names the next piece of work; the platform's label of the stage is the same.
2. Do as much of that work as this round allows, in the order below. Nobody answers questions during a round: when
   something is the person's decision, make the reasonable choice, record it with `notebook.py decision`, and say so.
3. End with two to four sentences to the person: what was found, what comes next, and any choice that is theirs.
   Never describe the notebook, the helper or the rounds; write about the research.

A message from the person during the research is the PI's instruction: record it with `decision --by pi` when it
changes the plan, then amend the plan (`plan --amend --reason`) rather than rewriting it.

## The order of work

It follows what each step needs from the one before, and nothing else.

**1. Plan (methods).** Before any outcome data is analysed, write `plan.json` and record it with `notebook.py plan`. It
needs `question`, `hypotheses`, `target` (the quantity that answers the question), `design`, `data`, `methods`,
`falsification` (what result would show the hypothesis wrong) and `successCriterion` (how you will know the analysis
answered the question). For a verification, `published` lists the published numbers to reproduce
(`[{label, value, source}]`): they are the scorer. A change later is an amendment with its reason; the first plan stays.
Exploring the data before the plan is allowed and is labelled as exploration.

**2. Data (data).** Register every file an analysis reads with `notebook.py data --path … --source …` (the source is
where it came from: a DOI and table number, a registry record, the person's upload). For the person's own tables, use
`dataset_semantics` to state what the columns mean.

**3. Analysis (stats).** Numbers come only from executed code:

- Python or R: the script reads its inputs and writes one JSON results file.
  `notebook.py run --dir … --id R1 --script <dir>/analysis/x.py --input <dir>/data/y.csv --results <dir>/runs/R1/results.json --purpose "…"`.
  A run is never rewritten: a corrected analysis is a new id. Fix every random seed. Read only files you pass as
  `--input`, because the re-run copies only those.
- A platform calculation (`research_calculate`: `meta.dl`, `faers.signals`, `design.*`, …): save the finished job's
  machine values to a JSON file and record it with `notebook.py engine --id R2 --engine meta.dl --job <jobId> --results …`.

**4. Findings.** One finding per claim, in `finding.json`, recorded with `notebook.py finding`:

```json
{"id": "F1", "statement": "…", "kind": "reproduced", "runs": ["R1"],
 "numbers": [{"label": "合并 HR", "value": 0.79, "run": "R1", "key": "pooled.hr", "published": 0.78}],
 "falsification": {"criterion": "the 95% CI includes 1", "outcome": "supported"},
 "sources": [{"id": "doi:10.…", "title": "…"}]}
```

`by` names the member whose work it is when it is not 统计's (`intel` for what a search or the literature established).
`kind` is `computed`, `reproduced` (a published result recomputed), `simulated` (never real-world evidence),
`prediction` (stated before the outcome was known), `null` (looked for and not found) or `literature` (a source's own
result, with its source). Every computed number names its run and the key in that run's results; the helper looks it
up and records whether it matches. A null result and a disagreement with the published value are findings like any
other: record them plainly.

**5. Verification (verify).** `notebook.py rerun --run R1` for every run a finding rests on. A re-run that differs or
fails names its cause: an unseeded random step, a file read but not recorded, a changed input. Fix it, record the fixed
analysis as a new run, and record the finding again under its id. Settle each finding's falsification outcome against
the criterion the plan stated, not a new one.

**6. Writing (writer).** Write the report as a template, `<dir>/report.template.md`, with every result number as a
reference `{{n:alias.key|f2}}`, then render it with `research_calculate` `action=render`, naming each alias as
`{"resultsPath": "<dir>/runs/R1/results.json", "receiptPath": "<dir>/runs/R1/receipt.json"}` (omit receiptPath for an
engine run), into a new file `<dir>/report.md`; record it with `notebook.py deliver --path <dir>/report.md --template …
--title …`; `deliver` lists any decimal in the report that no recorded run holds, so fix those before you go on. A number
from the literature keeps its citation. The report has: the question; the plan as registered and
every amendment; the data and where each came from; the methods; the findings, each with its run; the verification
results, including what did not reproduce; limitations; and a short statement of what was done by AI and that every
result number was rendered from a recorded run. Other formats (Word, slides, an evidence card) are layouts of the same
findings.

**7. Review (reviewer).** Start a sub-agent described as `审稿` whose prompt gives only the directory and the report
path, and asks it to read `notebook.jsonl`, the plan, the scripts, the results and the report, and to write
`<dir>/review.md`: numbered issues, each with its place, the problem and the fix. Never pass it your reasoning or the
conversation. Record it with `notebook.py review --path <dir>/review.md --issues N`. Answer every issue: fix it and
render again, or record a `decision` saying why not. Then `notebook.py close --summary "…"`.

## Kinds of research

**Verification** (`verification`) — the only kind with a scorer from the start: the published numbers.

- *Does a published meta-analysis still hold?* Take each included study's data from the paper's tables, forest plot or
  the trial's registry results; reproduce the published pooled estimate first. Then look for trials published after
  the review's search date (`clinical_trial_search`, `literature_search`) and for retractions and corrections
  (`literature_search` returns PubMed's publication types, which name a retracted publication); add and remove,
  recompute, and report what moved and by how much.
- *Does a publication match its registration?* `clinical_trial_snapshot` gives the registered outcomes, analysis and
  sample size; compare each with the publication and record every difference as a finding.
- *Pre-submission check of the person's manuscript.* Every reference is found as a real record (`literature_search`
  by title or DOI); every number that can
  be recomputed from what the paper reports is recomputed; the reporting checklist for its design is answered.

**The person's own data** (`own-data`). Choose the design the question needs and name it in the plan: a target trial
emulation (eligibility, treatment strategies, time zero, outcome, follow-up and the causal contrast, reported to
TARGET), a prediction model with internal and, where data allows, external validation (TRIPOD+AI), or a descriptive
cohort. Sensitivity analyses are named in the plan before the main analysis runs.

**Triangulation** (`triangulation`). Each line of evidence — genetic (Mendelian randomization on public summary
statistics), pharmacovigilance (`faers.signals`), trials, expression data — is its own runs and its own findings. A
joint conclusion states where the lines agree and where they do not; one line alone is never the conclusion.

**Simulation** (`simulation`). Plan the aims, data-generating mechanisms, estimands, methods and performance measures;
fix seeds; report Monte Carlo error. Every finding is `simulated`.

## What the team does not do

- choose the research question for the person;
- write up one public database analysed with one method as a paper;
- put a number in a report that no recorded run produced;
- leave out a null, contradicting or non-reproducing result;
- claim more than the design supports (association is not effect).
