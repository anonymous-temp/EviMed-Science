# Methods notes and research letters

Delivered with `--format letter`. Simulated findings answer only the questions the plan gave the route `simulation`; a re-analysis of published data takes the data route (`public-data`) with the paper's DOI and table as the source.

## Choose the format
A short article makes one verifiable point; it is not a compressed full paper. Journal instructions override every default below.

| Type | Purpose | Typical starting limits* |
|---|---|---|
| Letter/comment on a published paper | Identify a specific error, limitation, or alternative interpretation in one named article; add a focused check if useful | 300–800 words; 0–1 table/figure; 5–10 references |
| Research letter | Report one original result with enough methods to assess it | 600–1,000 words; 1–2 tables/figures; 6–12 references |
| Short methods note | Introduce or adapt a computational/statistical method and demonstrate its behaviour or utility | 1,000–2,000 words; 1–2 main displays; 10–20 references; technical supplement |

*Limits vary widely by journal and may count abstract, displays, and references differently. Check the exact article type before writing.

When no journal is named: choose a **comment** only when responding to an identified paper; choose a **methods note** when the contribution is a method plus validation; otherwise draft a **research letter** at 800 words, two displays, and ten references. Keep a one-page supplement plan. Do not label a new analysis “comment” merely to bypass review, or split one result into several letters.

## Structure that works
- **Title:** Name the method, data, and question. For a comment, include “Comment on [short article title]”; avoid rhetorical titles.
- **Problem—one paragraph:** State the precise gap and why it changes inference or practice. Cite the target paper or existing method directly.
- **What was done:** Give data/source, design, estimand, comparator, implementation, and primary analysis. Move implementation detail to the supplement, not the logic of the analysis.
- **Result—with numbers:** Lead with the primary estimate and 95% CI. For simulations give scenario, repetitions, estimate, and Monte Carlo standard error (MCSE); for re-analysis give published, reproduced, and alternative results. Include denominators and failures.
- **Meaning:** State the single supported implication and when the alternative method matters. Do not claim superiority from one favourable dataset or scenario.
- **Limitations:** Name threats specific to the evidence: selected scenarios, unavailable raw data, implementation differences, nonconvergence, external validity, or multiplicity. End without repeating the abstract.

## Simulation study: plan and report by ADEMP
Use **ADEMP**: Aims, Data-generating mechanisms, Estimands, Methods, Performance measures [1]. Write the simulation protocol before seeing method rankings.

- **Aims:** Define the question and conditions under which each method should succeed. Distinguish method evaluation from a demonstration.
- **Data-generating mechanisms (DGMs):** Specify distributions, parameters, sample sizes, clustering, missingness, censoring, and random-number generation. Use a factorial scenario grid where interactions matter; include realistic and adverse cases, not only the alternative’s ideal case.
- **Estimands:** Define the true target for every DGM, including its scale and how the truth is obtained. Ensure every method targets that same estimand unless the contrast is deliberately about estimands.
- **Methods:** Give packages/versions, options, tuning, convergence rules, and comparator implementation. Apply all methods to the same simulated dataset in a repetition; use common random numbers where appropriate. Pre-specify failed-fit handling.
- **Performance measures:** Pre-specify bias, empirical standard error (SE), confidence-interval coverage, power, and type I error as relevant. Also report RMSE, interval width, convergence, and computation time when they affect use.

For `R` repetitions with estimates `θ̂ᵣ`, true `θ`, and coverage/rejection proportion `p̂`:

| Measure | Estimate | MCSE |
|---|---|---|
| Bias | `mean(θ̂) − θ` | `sd(θ̂)/sqrt(R)` |
| Empirical SE | `sd(θ̂)` | approximately `sd(θ̂)/sqrt(2(R−1))` |
| Coverage | proportion of CIs containing `θ` | `sqrt(p̂(1−p̂)/R)` |
| Power / type I error | rejection proportion under alternative / null | `sqrt(p̂(1−p̂)/R)` |

Compute bias, empirical and model-based SE, coverage and their Monte Carlo SEs in your own code from the formulas of Morris et al. (2019) (rsimsum is not installed). Report MCSEs beside estimates, not as a supplement afterthought.

**Justify repetitions from required precision.** For a proportion, use `R ≥ p(1−p)/MCSE²`; conservative `p=0.5` gives `R ≥ 1/(4 MCSE²)`. Example: expected coverage 0.95 and target MCSE 0.005 requires at least `0.95×0.05/0.005² = 1,900` valid repetitions per scenario. Increase for bias/SE precision, rare failures, and scenario multiplicity; do not cite “1,000 is standard.” Record seeds and independent streams (`set.seed()` with reproducible parallel RNG; `numpy.random.SeedSequence` in Python). Report attempted, valid, and failed repetitions by method and scenario; never silently discard failures.

## Re-analysis of published data
1. **Freeze provenance:** Cite the paper and exact dataset release, accession, download date, code version, and licence. Preserve raw inputs and a data dictionary.
2. **Reproduce first:** Recreate eligibility, exclusions, variable coding, analysis population, and published model. Match the original table/figure numbers within rounding before introducing the alternative. Check sample sizes and denominators first.
3. **Resolve discrepancies:** Maintain a discrepancy log: published value, reproduced value, difference, and explanation (rounding, software defaults, missing data, coding, or irreproducibility). Request missing information when necessary; never silently “repair” the original analysis.
4. **Apply the alternative:** Change only the intended methodological component. Keep data, population, outcome, tuning budget, validation splits, and estimand constant unless a difference is the explicit research question.
5. **Report the difference:** Show a compact table `published / reproduced / alternative / change`, with uncertainty. Explain direction, magnitude, and practical consequence; distinguish failure to reproduce from a legitimate methodological choice.

## Fair method comparison
- Use the same DGMs, datasets, preprocessing, estimands, validation data, and information available at fitting time. Prevent test-set leakage and tuning on evaluation outcomes.
- Give every method a defensible implementation and comparable tuning/compute budget; use authors’ recommended settings where appropriate. Do not handicap a comparator through defaults intended for another problem.
- Evaluate null calibration (type I error), alternative performance (power), estimation (bias, empirical SE), and uncertainty (coverage, interval width). Report MCSEs and paired differences across repetitions where possible.
- Include scenarios where assumptions fail, but do not generalise beyond the scenario grid. Separate nonconvergence from statistical performance and show both.

## Supplement and tone
Supply runnable code, entry point, dependency lockfile/session information, software versions, seeds/RNG streams, full scenario grid, all performance tables with MCSEs, convergence logs, and a machine-readable results file. Include data-access instructions rather than redistributing restricted data. State which results are generated by which script.

When commenting on others’ work, be specific and numerical: “Using the authors’ data and model, we obtained X (95% CI …) rather than the reported Y; after [defined correction], Z.” Quote definitions precisely and acknowledge correct elements. Ask a genuine clarification when the source is ambiguous. Never allege misconduct, intent, incompetence, or fabrication; distinguish `could not reproduce` from `is wrong`. Confine the conclusion to the demonstrated discrepancy.

## References
1. Morris TP, White IR, Crowther MJ. Using simulation studies to evaluate statistical methods. *Stat Med*. 2019;38:2074–2102. DOI: 10.1002/sim.8086.
