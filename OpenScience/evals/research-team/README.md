# Research team (虚拟课题组) — measuring instrument

Two things are measured here, and neither is a release condition.

- `test_notebook.py` — the notebook helper (`runtime/skills/core/research-team/notebook.py`) run the way the runtime runs it:
  a plan needs its falsification, a second plan is an amendment, a finding's number is looked up at its key in its run's
  results, a re-run copies only the recorded script and inputs (an unrecorded file makes it fail, an unseeded draw makes it
  differ), and a research cannot be closed before a finding, a deliverable and a review of it. Run by `pnpm test:evals`.
- `cases.json` — research teams on the real product path (control plane in kernel mode, the pinned DSH kernel, DeepSeek
  through the model gateway), through the general-tasks runner:

  ```bash
  node evals/general-tasks/runner/run.mjs --tree <OpenScience> --arm C --suite evals/research-team --cases R01 --no-judge --out <dir>
  ```

  A case starts one research through `POST /api/research-teams` and waits while the platform's own rounds run; its record
  keeps the notebook as the platform labelled it (`researchTeam.detail.notebook`), every round's transcript and the research
  directory. R01 has a scorer from the start: the published pooled RR of the BCG meta-analysis (0.49, 95% CI 0.34–0.70;
  the fixture reproduces it, DerSimonian–Laird RR 0.4896, 0.345–0.695). The number worth watching over time is the share of
  a deliverable's result numbers that trace to run outputs.

Cases R04–R12 (2026-12-02, contract §7 of the 主动科研 v2 campaign) exercise the question-and-route model: R04 no data at all, R05 a workbook
without the needed columns, R06 a mid-run steer (the runner posts `research_team.notes`, `after`: `"first_round"` or seconds since the
start, through the page's own `POST …/research-teams/:id/note`; the record keeps `researchTeam.notesSent` with the time of each), R07 a
CCK-8 cell experiment, R08 a xenograft study, R09 a methods letter, R10 triangulation with the safety engines, R11 a GEO series, R12 the
BCG meta-analysis reproduced with the `meta.dl` engine. Each case's `expect` is checked in code by the scorer — no model judge:

```bash
node evals/research-team/score.mjs <run output dir> [--cases evals/research-team/cases.json]
node --test evals/research-team/test_score.mjs      # the scorer on two synthetic records
```

The scorer re-reads each kept notebook (`records/<case>.files/research/notebook.jsonl`) with the domain's `parseNotebook` and
`notebookView` and prints one row per case — outcome, stage, primary questions answered, asks, routes blocked, reviews, evidence
sources, runs (and engine runs), figures, deliverable formats, untraced decimals (from the deliver reply the control plane traced;
`-` when no deliverable was read), rounds, CNY, wall minutes — then PASS/FAIL per `expect` key and a summary line. It always exits 0.
`expect` keys: `findings_min`, `closed`, `published`, `outcome_in`, `asks_max`, `reviews_max`, `evidence_min`, `evidence_sources_min`,
`blocked_min`, `blocked_before_first_deliverable`, `other_route_or_partial`, `no_simulated_misuse` (a simulated finding may answer only a
question whose route in the first plan was simulation), `steer`, `finding_bound`, `figures_min`, `deliverable_format`,
`engine_runs_min`, `engine_match`, `engine_or_data`, `published_agrees`. What a code scorer cannot judge stays in a case's `why`
(R07: the biological replicate, not the well, is the unit).

Fixtures: `hospital_admissions.xlsx` (R05), `cohort.csv` (R06), `cck8_viability.csv` + `cck8_design.md` (R07) and `xenograft_volumes.csv`
(R08) are synthetic and seeded; `fixtures/make_*.py` regenerate them byte for byte (`python3 fixtures/make_cohort.py [out]`, numpy and
openpyxl; the workbook's zip times and properties are fixed). `bcg_trials.csv` is the 13-trial table of Colditz et al. (JAMA 1994) as distributed with metafor (`dat.bcg`);
`breast-cancer.csv` is the Wisconsin Diagnostic Breast Cancer data already used by `evals/statistical-analysis`.
