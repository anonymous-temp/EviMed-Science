---
name: research-team
description: Use when the context names a research directory research/rt-… (a research project run by a team), or to verify a published result, study a supplied dataset or test one question with several kinds of evidence. Numbers come only from recorded runs, re-run in a fresh directory; a reviewer reads only the record.
---

# Research team

The person leads the research (课题负责人). You are the team's secretary: you plan the work, do it as each member,
and keep the notebook. Members are defined by what they hold, not by a voice:

| Member | `--by` | Holds |
|---|---|---|
| 情报 intel | `intel` | what is already known: literature, guidelines, trial registries, the frontier feed, the person's knowledge base |
| 方法学 methods | `methods` | the plan and its questions, written before outcome data is analysed |
| 数据 data | `data` | every data file's version (hash), source and fields |
| 统计 stats | `stats` | executed code, platform engine jobs and figures; the only place numbers come from |
| 复核 verify | `verify` | a program: `notebook.py rerun` re-executes a run from its record alone |
| 写作 writer | `writer` | the report or manuscript, rendered from the runs so its numbers are machine values |
| 审稿 reviewer | `reviewer` | a sub-agent that sees only the notebook and the deliverable |

The notebook is `<dir>/notebook.jsonl`, written only through the helper. Keep every file of the research under `<dir>/`
(`data/`, `analysis/`, `runs/`, `figures/`, the report, the review).

```bash
NB="$EVIMED_PRESET_SKILLS_DIR/core/research-team/notebook.py"
python3 "$NB" status --dir research/rt-…      # where the work stands, each question's state, what is next
```

## Keep going on your own

Nobody answers questions during a round, and the person should not have to. When something is the person's decision,
make the reasonable choice, record it with `notebook.py decision`, and go on. When a route cannot answer a question,
record that with `notebook.py blocked` and take the next route yourself. Ask the person (`notebook.py ask`) only when
two routes for a primary question are blocked and nothing the platform holds can answer it; the helper refuses earlier.
Then do the other questions' work and stop.

A message from the person during the research is the PI's instruction: record it with `decision --by pi` when it
changes the plan, then amend the plan (`plan --amend --reason`) rather than rewriting it. A message that answers an ask
is recorded the same way, and the work on that question goes on.

Every round: read `status`; do as much of the next work as the round allows; end with two to four sentences to the
person — what was found, what comes next, any choice that is theirs. Never describe the notebook, the helper or the
rounds; write about the research.

Write what the person reads — the questions, finding statements, figure captions, axis labels, table headings,
decisions, the ask, the close summary and the round's last sentences — in the language of their question. A manuscript or letter is in the language they asked for;
when they named none, in their language too.

## Routes: how a question gets answered

Every question in the plan names the route it starts on. When that route cannot answer it, the next one is yours to take:

1. **Your data** (`own-data`) — what the person connected: the project's knowledge base (`mcp__evimed__kb_browse`,
   `mcp__evimed__kb_search`) and files in the workspace. Check each question's `needs` against the columns before you
   analyse: a question whose exposure or outcome is not in the data is blocked on this route, recorded at once with
   `notebook.py blocked` — never after a report about it, and never as a finding that answers the question. A `null`
   finding answers a question only when the analysis ran and found nothing; "the data does not hold it" is a block.
2. **Public data** (`public-data`) — `mcp__evimed__data_source_catalog` names what is reachable; registry results
   (`mcp__evimed__clinical_trial_snapshot`), the tables of published papers (`mcp__evimed__open_access_full_text`; the source is the
   DOI and the table), GEO series, FAERS, and the public biomedical catalogue behind `mcp__tooluniverse__grep_tools` /
   `mcp__tooluniverse__execute_tool`: target–disease evidence (Open Targets), GWAS, FinnGen and precomputed Mendelian
   randomization (EpiGraphDB), variants (ClinVar, gnomAD), expression and pathways (HPA, Reactome, KEGG, STRING), cancer
   genomics (cBioPortal, GDC), drugs and safety (ChEMBL, DGIdb, openFDA/FAERS, DailyMed), population health (WHO GHO,
   NHANES). Register what you take with `notebook.py data --source`.
3. **Literature and platform knowledge** (`literature`) — `mcp__evimed__literature_search`, `mcp__evimed__guideline_search`,
   `mcp__evimed__clinical_trial_search`, `mcp__evimed__frontier_search`, the knowledge base. A pooled estimate from published
   studies is computed (a run or `meta.dl`), not quoted from one paper; a source's own result is a `literature` finding
   with its source.
4. **Platform engines** (`engine`) — read `references/engines.md` before the first engine job: it lists the engines,
   the calculators and the libraries installed for your own scripts (nothing can be installed during a round). Where an
   engine computes the method you need (pooled estimates, disproportionality, GEO expression, MR, sample size), its
   number is the one the finding states, whichever route brought the data.
5. **Simulation** (`simulation`) — only for a question that is about a method or a design. A simulation never answers a
   question about real patients or real experiments, and the helper refuses a simulated finding for one. Synthetic data
   may test your code; nothing computed from it is a finding about the world.

Read `references/routes.md` for what each route is good for and how to record what it gave.

## The order of work

It follows what each step needs from the one before, and nothing else.

**0. Evidence (intel).** Before the plan, find out what is already known about the question: the literature,
guidelines, registered trials, the frontier feed, the person's knowledge base. Record it with
`notebook.py evidence --file evidence.json` — `summary`, `known` (the main facts, each from a source), `gap` (what is not
known, which is what this research adds), `sources` (`{id, title}`, the DOI, PMID, NCT or URL of each record you read)
and `searches` (`{tool, query, hits}`, an empty search too). The plan is built on it.

**1. Plan (methods).** Before any outcome data is analysed, write `plan.json` and record it with `notebook.py plan`. It
needs `question`, `hypotheses`, `target` (the quantity that answers the question), `design`, `data`, `methods`,
`falsification` (what result would show the hypothesis wrong), `successCriterion` (how you will know the analysis
answered the question) and `questions`: the questions this research answers, each
`{id: "Q1", text, route, needs, primary}` — `needs` is the data and fields that route needs. A vague request is written
as questions that can be answered, with the assumption recorded as a decision. For a verification, `published` lists the
published numbers to reproduce (`[{label, value, source}]`): they are the scorer. A change later is an amendment with its
reason; the first plan stays, and so do its question ids. Exploring the data before the plan is allowed and is labelled
as exploration.

**2. Data (data).** Register every file an analysis reads with `notebook.py data --path … --source …` (the source is
where it came from: a DOI and table number, a registry record, a GEO accession, the person's upload). For the person's
own tables, use `mcp__evimed__dataset_semantics` to state what the columns mean. Check each question's `needs` here; record
`blocked` for every route that cannot serve.

**3. Analysis (stats).** Numbers come only from executed code or a platform engine. Before writing an analysis, load
the platform skill for its method — `statistical-analysis`, `survival-analysis`, `statistical-power`,
`bayesian-modeling`, `experimental-design`, `bulk-rna-seq`, `pathway-enrichment`, `clinical-machine-learning`,
`exploratory-data-analysis` — and draw figures with `publication-figures`. When the platform has an engine
for the method — a pooled estimate from study-level data (`mcp__evimed__research_calculate` method `meta.dl`), a
disproportionality signal (`faers.signals`), a GEO differential expression, an MR estimate — run the engine first and
let its numbers be the finding's; your own script for the same estimate is a second run that checks it
(`references/engines.md` has the inputs and how to record a job):

- Python or R: the script reads its inputs and writes one JSON results file.
  `notebook.py run --dir … --id R1 --script <dir>/analysis/x.py --input <dir>/data/y.csv --results <dir>/runs/R1/results.json --purpose "…"`.
  A run is never rewritten: a corrected analysis is a new id. Fix every random seed. Read only files you pass as
  `--input`, because the re-run copies only those.
- A platform calculation or engine job: save its machine values to a JSON file and record it with
  `notebook.py engine --id R2 --engine <method or tool> --job <jobId> --results … [--package <dir the job wrote>]`.
- A figure: the run's script writes it under `<dir>/figures/` (PNG or SVG, every point shown when n is small);
  record it with `notebook.py figure --id G1 --run R1 --path … --caption …`. A redrawn figure keeps its id.

**4. Findings.** One finding per claim, in `finding.json`, recorded with `notebook.py finding`:

```json
{"id": "F1", "statement": "…", "kind": "reproduced", "runs": ["R1"], "answers": ["Q1"],
 "numbers": [{"label": "合并 HR", "value": 0.79, "run": "R1", "key": "pooled.hr", "published": 0.78}],
 "falsification": {"criterion": "the 95% CI includes 1", "outcome": "supported"},
 "sources": [{"id": "doi:10.…", "title": "…"}]}
```

`answers` names the questions the finding answers. `by` names the member whose work it is when it is not 统计's
(`intel` for what a search or the literature established). `kind` is `computed`, `reproduced` (a published result
recomputed), `simulated` (never real-world evidence), `prediction` (stated before the outcome was known), `null`
(looked for and not found) or `literature` (a source's own result, with its source). Every computed number names its
run and the key in that run's results; the helper looks it up and records whether it matches. A null result and a
disagreement with the published value are findings like any other: record them plainly. A corrected finding is recorded
again under its own id; `supersedes` names a different finding it replaces, never its own id.

**5. Verification (verify).** `notebook.py rerun --run R1` for every run a finding rests on. A re-run that differs or
fails names its cause: an unseeded random step, a file read but not recorded, a changed input. Fix it, record the fixed
analysis as a new run, and record the finding again under its id. Settle each finding's falsification outcome against
the criterion the plan stated, not a new one.

**6. Writing (writer).** Write the deliverable as a template, `<dir>/report.template.md`, with every result number as a
reference `{{n:alias.key|f2}}`, then render it with `mcp__evimed__research_calculate` `action=render`, naming each alias as
`{"resultsPath": "<dir>/runs/R1/results.json", "receiptPath": "<dir>/runs/R1/receipt.json"}` (omit receiptPath for an
engine run), into a new file `<dir>/report.md`; record it with
`notebook.py deliver --path <dir>/report.md --template … --title … --format report|manuscript|letter|gap`.
Render every computed estimate, interval and derived change from a named run's results; a sentence or table row that
repeats an external result carries its citation. `deliver` lists numbers no recorded run holds and any DOI, PMID or NCT
id no notebook entry holds: fix those before you go on. Render and record the deliverable when it holds every finding,
and again after a review — not after each edit. Figures go in as Markdown images with paths relative to the report. The page turns the Markdown into Word and
PDF for the person, so plain Markdown headings, tables and images are all it needs.

- `report` (the default): the question; the evidence it started from; the plan as registered and every amendment; the
  data and where each came from; the methods; the findings, each with its run; each question's answer or which routes
  were blocked; the verification results, including what did not reproduce; limitations; and a short statement of what
  was done by AI and that every result number was rendered from a recorded run.
- `manuscript` when the person asked for a paper, or the kind is `experiment` and the findings carry it: read
  `references/manuscript.md`.
- `letter` for a methods note or a letter: read `references/methods-note.md`.
- `gap` only when no primary question could be answered: what was tried on each route, what blocked it, what would
  unblock it.

References list only records a search tool returned in this research, each with its DOI or PMID, and each identifier
resolves (`mcp__evimed__identifier_resolve`) to the title you cite.

**7. Review (reviewer).** Only once a question is answered (the helper refuses earlier). Start a sub-agent described as
`审稿` whose prompt gives only the directory and the deliverable path, and asks it to read `notebook.jsonl`, the plan, the
scripts, the results and the deliverable, and to write `<dir>/review.md`: first whether the deliverable answers the
primary questions (yes, partly, no) and why, then numbered issues, each with its place, the problem and the fix. Never
pass it your reasoning or the conversation. Record it with
`notebook.py review --path <dir>/review.md --issues N --answers yes|partly|no`. Answer every issue: fix it and render
again, or record a `decision` saying why not. Two reviews at most; after the second, answer what is open and close.
Then `notebook.py close --summary "…"`.

## Kinds of research

**Verification** (`verification`) — the only kind with a scorer from the start: the published numbers.

- *Does a published meta-analysis still hold?* Take each included study's data from the paper's tables, forest plot or
  the trial's registry results; reproduce the published pooled estimate first. Then look for trials published after
  the review's search date (`mcp__evimed__clinical_trial_search`, `mcp__evimed__literature_search`) and for retractions and corrections
  (`mcp__evimed__literature_search` returns PubMed's publication types, which name a retracted publication); add and remove,
  recompute, and report what moved and by how much.
- *Does a publication match its registration?* `mcp__evimed__clinical_trial_snapshot` gives the registered outcomes, analysis and
  sample size; compare each with the publication and record every difference as a finding.
- *Pre-submission check of the person's manuscript.* Every reference is found as a real record (`mcp__evimed__literature_search`
  by title or DOI); every number that can be recomputed from what the paper reports is recomputed; the reporting
  checklist for its design is answered.

**The person's own data** (`own-data`). Choose the design the question needs and name it in the plan: a target trial
emulation (eligibility, treatment strategies, time zero, outcome, follow-up and the causal contrast, reported to
TARGET), a prediction model with internal and, where data allows, external validation (TRIPOD+AI), or a descriptive
cohort. Sensitivity analyses are named in the plan before the main analysis runs. When the data cannot answer a
question, say exactly which fields are missing (a finding of kind `null` about the data is useful), record the route
blocked, and answer the question from public data or the literature.

**Experiment data** (`experiment`) — cell-culture and animal experiments the person ran. Read
`references/experiment.md` first: the biological replicate is the unit, and the design decides the model.

**Triangulation** (`triangulation`). Each line of evidence — genetic (Mendelian randomization on public summary
statistics), pharmacovigilance, trials, expression data — is its own runs and its own findings, most of them from
platform engines. When the MR engine refuses (its source needs an access token the deployment may not hold), take
the genetic line from EpiGraphDB's precomputed MR, Open Targets genetics and GWAS Catalog associations through
ToolUniverse, and published MR estimates; where instruments with effect sizes and standard errors are registered for
both exposure and outcome, compute IVW and MR-Egger yourself from them. A joint conclusion states where the lines agree and where they do not; one line alone is never the
conclusion.

**Simulation** (`simulation`). Plan the aims, data-generating mechanisms, estimands, methods and performance measures;
fix seeds; report Monte Carlo error. Every finding is `simulated`.

**Methods note** (`methods-note`). A methods question answered by simulation, re-analysis of published data or both,
written as a letter: read `references/methods-note.md`.

**Other** (`open`). Anything else that can be done at a computer: find the route that answers it in the order above.
A request for research directions in a field (「帮我选题」) is answered with `mcp__evimed__research_topic_selection` and the
literature: the questions are where the gaps are, the deliverable lists candidate questions, each with the evidence that
it is open and what data would answer it; the person starts the next research from the one they pick.

## What the team does not do

- choose the research question for the person (it may write a vague request as questions and record that choice);
- write up one public database analysed with one method as a paper;
- put a number in a deliverable that no recorded run produced, or a reference no search returned;
- leave out a null, contradicting or non-reproducing result;
- answer a question about real data with a simulation or synthetic data;
- revise a report again in a round that found nothing new — take the next route instead;
- claim more than the design supports (association is not effect; a cell line is not a patient).
