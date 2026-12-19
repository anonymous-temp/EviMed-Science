# Platform engines, calculators and libraries

An engine is the platform's own implementation of a method or a whole pipeline. Where the platform has an engine for
the method, the number a finding states comes from the engine, and your own script is the check beside it: the
engine's receipt is what lets the result travel (an evidence card carries only engine-computed numbers). For anything
else write your own script. Either way the numbers come from a recorded run.

## Engines: `mcp__evimed__research_calculate`

One aggregate JSON input file in the workspace (`inputPath`), a fixed method, a result with an engine receipt. Before
writing an input, call it with `action=describe` and the method: it returns the input's shape, an example the engine
accepts and what the method assumes. Write the file in that shape, by a script from registered data.

| Method | What it computes |
|---|---|
| `meta.dl`, `meta.re`, `evidence.pool` | pooling of study effects `yi` with variances `vi` (log scale for OR, RR, HR): `meta.dl` DerSimonian-Laird with a Wald interval, `meta.re` a named model (REML with HKSJ for few studies); `evidence.pool` adds its cross-checks |
| `mr.power`, `mr.overlap_bias` | MR power or minimum detectable effect (needs a causal effect or a target power), and the bias from sample overlap |
| `review.consistency` | printed statistics checked by code: test statistic and P, interval and P, GRIM, n/N and percent |
| `evidence.network`, `evidence.dose_response`, `evidence.shrinkage` | network meta-analysis of connected contrasts; dose–response across grouped doses; shrinkage of one estimate |
| `evidence.reconstruct_km` | individual time-to-event data reconstructed from a Kaplan–Meier curve and its risk table (Guyot). The points come from `curve_digitize` or from a script reading a supplementary table, never read off a figure by eye |
| `faers.signals` | ROR, PRR, χ² and IC on 2×2 report tables (build them from `mcp__evimed__adr_case_query` counts) |
| `bibliometric.network` | a co-occurrence network from weighted pairs |
| `design.analytic` | sample size and power: two-arm fixed, group sequential, Simon two-stage, single-arm exact binomial |
| `design.simulate`, `design.assurance`, `design.grid` | simulated power, bias and duration; assurance over a design prior; a grid over design and truth |
| `design.procova`, `design.confirmatory`, `design.dose`, `design.bayesian`, `design.win_ratio` | prognostic-covariate adjustment, interim analyses, dose finding, Bayesian phase II, a hierarchical composite |
| `comparator.evalue`, `comparator.bias_analysis` | the E-value of an observed ratio; a bias analysis of an aggregate ratio |
| `comparator.negative_control`, `comparator.tipping_point`, `comparator.borrowing`, `comparator.map_prior` | negative-control calibration; how many missing outcomes overturn a result; borrowing from historical controls; a meta-analytic-predictive prior |
| `accrual.poisson_gamma` | an accrual forecast from site rates |
| `population.*`, `patients.*` | simulated populations and patient outcomes from stated or published parameters: the simulation route, and a finding from them is `simulated` |

`action=render` renders a report template from results files (step 6 of the skill).

## Engines: managed jobs

| Need | Tool |
|---|---|
| A full pharmacovigilance analysis and report | `mcp__evimed__drug_safety_analysis` |
| Adverse-event signals with their source evidence | `mcp__evimed__adr_signal_analysis` |
| Mendelian randomization on public summary statistics | `mcp__evimed__mendelian_randomization` — needs an OpenGWAS token the deployment may not hold; when it refuses, record the engine route blocked and take the genetic line from ToolUniverse (below) |
| A GEO series and two-group differential expression | `mcp__evimed__gene_expression_series`, then `mcp__evimed__gene_expression_differential` (Welch t-test with Benjamini–Hochberg; write "not limma" wherever the method is named; the series' capture directory is the data) |
| A new systematic review and meta-analysis from a topic | `mcp__evimed__meta_analysis` — tens of minutes; only when no usable review exists and the question needs one. Its included-studies table is data; its pooled numbers are engine results |
| Publication networks and trends | `mcp__evimed__bibliometric_analysis`, or `bibliometric.network` on records you hold |
| Research directions on a topic | `mcp__evimed__research_topic_selection` — only when the person asked for directions or the question is where the gaps are |
| A second review of a manuscript | `mcp__evimed__peer_review` — never instead of the reviewer sub-agent; record its report with `notebook.py note --by reviewer` |

`action=start` returns a job id; `action=status` with `waitSeconds` waits for it. Poll until it is completed or failed,
doing other work between polls when there is some. A failed job is a result too: record the route blocked with the
error it gave. Never write down what the engine would probably have returned.

## Calculators

- `mcp__evimed__clinical_score` — clinical scales and multi-step clinical formulas from their published definitions.
- ToolUniverse calculators (`mcp__tooluniverse__execute_tool`, inline data only, no file paths): `MetaAnalysis_run`
  (fixed and random effects from effects and standard errors), `Survival_kaplan_meier`, `Survival_log_rank_test`,
  `Survival_cox_regression`, `Epidemiology_nnt`, `Epidemiology_diagnostic` (sensitivity, specificity, PPV, NPV and
  likelihood ratios from a 2×2 table), `Epidemiology_bayesian` (post-test probability), `ROC_analysis`,
  `DoseResponse_fit_curve`, `DoseResponse_calculate_ic50` and `DoseResponse_compare_potency` (Hill 4PL; IC50/EC50 for
  cell experiments), `DataQuality_assess`, `MR_estimate` (IVW, MR-Egger and weighted median with Cochran's Q from
  harmonized instrument betas and standard errors), and the clinical calculators (`ClinicalCalc_*`).

A calculator's answer is recorded like an engine job: its returned values in `<dir>/runs/Rk/results.json`, its inline
input saved beside them, recorded with `notebook.py engine --engine <tool name> --job inline --input <the input file>`. A second implementation in your own script
is welcome; for a number a finding rests on, it is expected.

## Public data: ToolUniverse

`mcp__tooluniverse__grep_tools` finds a tool by what it does (`pattern` "GWAS", "MR", "ClinVar", "FAERS",
"expression" …); `mcp__tooluniverse__get_tool_info` gives its parameters — call it before a tool's first
`execute_tool`, because parameter names are not guessable (`exposure_trait`, not `exposure`), and a refusal names the argument
to correct; `mcp__tooluniverse__execute_tool` runs it.
Among them: Open Targets (target–disease associations and their evidence), GWAS Catalog associations,
FinnGen, EpiGraphDB (precomputed MR and genetic correlations), ClinVar, gnomAD, dbSNP, Ensembl, UniProt, HPA,
Reactome, KEGG, STRING, g:Profiler, Enrichr, cBioPortal, GDC, ChEMBL, PubChem, DGIdb, DrugCentral, openFDA and FAERS
analytics with FAERS counts by outcome, age, route, country and indication, DailyMed, RxNorm, the NCI Thesaurus, PharmGKB
variant annotations, PubMed and Europe PMC guideline searches and the NCCN patient guidelines, WHO GHO, NHANES, HPO,
MONDO, ClinGen, PanelApp, IntAct, ChEBI, Cellosaurus, PubChem BioAssay, AlphaFold summaries, AlphaMissense protein
scores, PDBe and RCSB structure records, NCBI Datasets genes, BioThings (DDInter, RepoDB, TTD and other knowledge bases),
Open Targets variant annotations, OMA orthologs, ReMap, UniBind and ENCODE SCREEN regulatory elements, ENA studies,
MGnify samples, 4DN data, ImmPort studies, AOP-Wiki key events, AMPSphere antimicrobial peptides, M-CSA enzymes,
SwissLipids, Open Genes, SGD, NIH grants (OpenNIH), Semantic Scholar, Crossref and retractions, iCite, OpenCitations,
Europe PMC citations, PubTator and Europe PMC annotations, medRxiv and bioRxiv. Register the returned `capture.path` directly with
`notebook.py data --path … --source "tooluniverse:<tool> <arguments>"` and read the tool output from the preserved
gateway JSON's `result` field in your analysis script.
A provider that does not answer is that source blocked, not a reason to stop.

## Libraries for your own scripts

Installed, and nothing else can be installed during a round:

- Python: numpy, scipy, pandas, pyarrow, statsmodels (including `statsmodels.stats.meta_analysis.combine_effects` for
  fixed, DerSimonian–Laird and Paule–Mandel pooling, and `multipletests`), scikit-learn, lifelines (Kaplan–Meier,
  log-rank, Cox), pydeseq2, gseapy, scanpy and anndata, biopython, rdkit, xgboost, lightgbm, shap, matplotlib,
  seaborn, openpyxl.
- R 4.2: survival, nlme, MASS, mgcv, boot, splines, ggplot2, metafor (including bivariate diagnostic pooling with
  `rma.mv`), lme4 with lmerTest and pbkrtest (Kenward-Roger degrees of freedom for few replicates), geepack, emmeans, multcomp, mice, glmnet, sandwich, lmtest, cmprsk, pwr, broom, readxl, DESeq2,
  edgeR, limma, org.Hs.eg.db.

## Managed jobs and calculators: recording

1. Save the machine values to `<dir>/runs/Rk/results.json` exactly as the tool returned them — copied by a script from
   the job's result file where there is one, never rounded or retyped.
2. `notebook.py engine --dir … --id Rk --engine <method or tool name> --job <jobId> --results <dir>/runs/Rk/results.json
   [--input <files it read>] [--package <the directory the job wrote>] --purpose "…"`.
3. Findings bind their numbers to `Rk` and a key in that file, as for any run. An engine run is not re-run by
   `notebook.py rerun`; the engine's own receipt is its record.
