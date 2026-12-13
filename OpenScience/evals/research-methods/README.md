# Research-method acceptance: MR, bibliometrics, topics, statistics, peer review

Counterexamples and positive controls for the method gaps found in the
2026-12-10 deliverable audit (D2, D4, D5) and the 2026-12-12 tool review.

- `cases.json`: every case has a partner of the opposite role. `judge: blind`
  cases are graded by an independent reader who sees the deliverable and the
  case, not the skill; `judge: test:<name>` cases run here.
- `test_research_methods.py`: calls the shipped engines and helpers (MR verdict,
  Kleinberg burst detector, `analysis_methods`, topic identifier parser). An
  engine missing from the checkout is skipped and reported as unchecked.
- `scoring.py`: `references <deliverable>` gives the share of cited works with a
  matching source text in `evidence-records.json`. The topic preflight uses
  the same diagnostic. It separates metadata-only matches, absent matches,
  unreadable inputs and an empty citation set. An AI summary alone earns no
  credit. The advisory never blocks delivery and cannot establish whether a
  source supports the cited claim. `flaws <judgements.json>` gives
  planted-flaw recall and false flags on the flaw-free control. No cases gives
  `null`, never a pass.
- `fixtures/synthetic-cohort-control.txt`: the flaw-free counterpart of
  `../peer-review/fixtures/data/manuscripts/synthetic-cohort-manuscript.txt`.

```bash
OPENBLAS_NUM_THREADS=1 python -m pytest -q evals/research-methods
```

Not covered here: allele harmonisation in TwoSampleMR (R side), the platform's
run-status classification, and every blind case until a judged run is recorded.
