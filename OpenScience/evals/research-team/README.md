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

Fixtures: `bcg_trials.csv` is the 13-trial table of Colditz et al. (JAMA 1994) as distributed with metafor (`dat.bcg`);
`breast-cancer.csv` is the Wisconsin Diagnostic Breast Cancer data already used by `evals/statistical-analysis`.
