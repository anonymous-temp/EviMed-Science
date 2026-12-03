# Cell-culture and animal experiment data

The team analyses data the person ran in the lab; it has no lab. Questions about these data take the route `own-data`; a question the data cannot answer goes to the literature like any other.

## Unit of analysis
- Define the **experimental unit** (smallest independently treatment-assigned entity) and **biological replicate** (independent mouse, donor, or culture preparation). Infer at experimental-unit level and explain any distinction.
- Technical replicates—readings, wells from one suspension, fields within wells, cells within fields—measure precision, not biology. Use for QC, then average or model nesting; never count as independent `n`.
- Nest cells/fields/wells in cultures/plates, pups in litters, and mice in cages; add random effects or aggregate at assignment level. Cage-assigned treatment means cage is `n`. Model litter/cage, batch, plate, sex, and day as relevant. With one biological replicate, describe only.

## Interrogate the upload
Preserve raw data. Use R `read.csv()`, `str()`, `duplicated()`, `summary()`, `table()` or Python `pandas.read_csv()`, `.info()`, `.duplicated()`, `.describe()`, `.value_counts()`.

Ask the data:
- What is one row? Map IDs and hierarchy `experiment / animal or culture / well / field or cell / time`; identify long/wide layout.
- What are groups, doses, times, pairing, baseline, batches, and missing-value codes? Cross-tabulate group × time × batch; check counts, duplicate IDs, ranges, zeros, and group-specific missingness.
- Are values raw, blank-subtracted, transformed, loading-control-normalized, or fold changes? Recover formulas/denominators; never normalize twice or treat raw and derived outcomes as independent.
- Plot biological points; inspect spread, mean–variance relations, and residuals on the analysis scale. Detect treatment–plate/cage confounding and differential attrition.

Ask the uploader only what data cannot reveal: allocation unit, independent repeats, randomisation, blinding, exclusions, QC, censoring, and normalization. Never infer these from a polished table.

## Core analyses
Pre-specify outcome, estimand, contrasts, population, covariance structure, and multiplicity family. Report estimates, 95% CIs, exact P values, and `n`; never choose a test for its P value.

| Design | R / Python | Requirements |
|---|---|---|
| Two groups | Independent Welch: `t.test(y~g)` / `scipy.stats.ttest_ind(..., equal_var=False)`; paired: `t.test(..., paired=TRUE)` / `ttest_rel()` | Mean or paired difference with CI. For ordinal/skew: `wilcox.test()` / `mannwhitneyu()`; name the location estimand. |
| Several groups | `lm()`/`aov()` then `emmeans::emmeans(fit, pairwise~g, adjust="tukey")`; `statsmodels.formula.api.ols()`, `pairwise_tukeyhsd()` | Omnibus result plus adjusted planned contrasts; use `p.adjust(...,"holm")` for other pre-defined families. Rank alternative: `kruskal.test()`, then `pairwise.wilcox.test(y, g, p.adjust.method = "holm")` (or `scipy.stats.kruskal`, `mannwhitneyu` and `statsmodels.stats.multitest.multipletests(method="holm")`). |
| Factorial | `lm(y~A*B)` / `ols('y~A*B')`; `emmeans()` | Assess interaction first; report adjusted simple effects when present. Do not portray main effects as universal. |
| Repeated measures/growth | `lme4::lmer(y~g*time+(time|id))` / `statsmodels.MixedLM.from_formula()`; serial correlation via `nlme::lme()` | Random effects at biological-unit level; consider slopes and serial correlation; use flexible time if nonlinear. Test group×time and adjusted contrasts, not separate time-wise tests; examine dropout. |

For small samples, use exact or permutation tests preserving pairing, blocks, cages, or litters: `coin::independence_test()`, `permute::shuffleSet()`, `scipy.stats.permutation_test()`. Report effect sizes with CIs [7]. Do not claim equivalence from non-significance; avoid overfitting and tiny-sample bootstrap CIs.

## Dose–response and IC50/EC50
Fit a four-parameter logistic (bottom, top, log-potency, slope) [4]. R: `drc::drm(y~dose, fct=LL.4())`, `ED(fit,50,interval="delta")`. Python: `scipy.optimize.curve_fit()` and biological-replicate bootstrap/profile CI.
- Use log-dose, defensible bounds/starts, and adequate spacing; keep zero-dose controls for QC/plots but not logarithms. Define absolute versus vehicle-relative IC50.
- Fit replicate curves separately or use nonlinear mixed models; never pool wells as independent. Report IC50/EC50 **with 95% CI**, slope, asymptotes, units, diagnostics, and points. Do not extrapolate potency beyond tested doses.

## Assays
- **qPCR:** Follow MIQE 2.0 [2]. Establish reference-gene stability across conditions, using multiple stable references where required; check efficiency, specificity, controls, and technical QC. For ΔΔCt [3], analyse per-biological-sample ΔCt with `lm()`/`lmer()`, not fold change; display `2^-ΔΔCt`. Use efficiency-corrected normalization when needed and name the calibrator.
- **Western blot:** Use background-corrected target/loading-control ratios within the linear range; demonstrate loading-control stability. Analyse `log(target/loading)` (or log ratio to control) using `lm()`/`lmer()`; back-transform to geometric mean ratios with CIs. Model blot/batch; retain uncropped originals.
- **Flow cytometry:** Keep positive/total counts per biological sample, gating hierarchy, controls, and blinded gates. Fit binomial/beta-binomial GLMM, e.g. `glmmTMB::glmmTMB(cbind(pos,total-pos)~g+(1|id),family=betabinomial())`; cells are not replicates. Report proportions and adjusted effects with CIs.
- **CCK-8/MTT:** Blank-subtract OD, normalize to same-plate vehicle, and model plate effects at biological-replicate level—not well level. Use 4PL for dose curves; reduced signal alone does not establish cell killing.
- **Colony formation:** Pre-define plating efficiency and surviving fraction. Use negative-binomial GLM/GLMM (`MASS::glm.nb()`, `lme4::glmer.nb()`) for counts, with cells-plated offset where appropriate, or log surviving fraction per independent experiment. State dilution and zero-count handling.
- **Wound healing:** Use blinded fixed area rules and baseline-derived closure. Model repeated area/closure with fields nested in wells/cultures (`lmer()`), baseline, and group×time; fields are not `n`, and final-only percentages discard baseline information.
- **Xenografts:** Model log tumour volume using mouse-level mixed effects and flexible time. Compute per-mouse endpoint AUC at actual times (`DescTools::AUC()` / `numpy.trapz()`) and compare with CIs. Address informative truncation from death/euthanasia; never analyse survivors only.
- **Survival/volume endpoint:** Pre-specify first threshold crossing as event and last adequate assessment as censoring. Use Kaplan–Meier/log-rank [5]: R `Surv()`, `survfit()`, `survdiff()`, `coxph()`; Python `lifelines.KaplanMeierFitter`, `logrank_test`, `CoxPHFitter`. Show risk table, events/censoring, median survival CI, and effects. Interpret hazard ratios only when proportional hazards is defensible; volume endpoints are surrogates.

## Outliers, figures, integrity
- Apply only pre-stated, outcome-independent exclusions; log each reason and show sensitivity with questionable points retained. Never remove points to improve P or after seeing group effects.
- Plot every biological point and paired trajectories [6]. Use mean ± SD or median with IQR; label which and biological `n` per panel. Never use unlabeled SEM bars or SEM without `n`.
- Retain originals/source data. Use only uniform linear whole-image adjustments; disclose splicing. Never duplicate, erase, or selectively alter content. Follow journal image-integrity policy; supply full blots, markers, exposures, and source data.

## Reporting and claims
Attach **ARRIVE 2.0** to animal reports; cover Essential 10: design, sample size, inclusion/exclusion, randomisation, blinding, outcomes, statistics, animals, procedures, results [1]. Use **MDAR** for materials/design/analysis/reporting [8].

State biological `n` per group/time, technical-replicate handling, allocation unit, randomisation, blinding, exclusions/attrition, tests/contrasts, software/versions, and all outcomes. Separate exploratory from confirmatory work.

Never infer clinical efficacy from in vitro activity, general mechanism from one cell line, causality from association, or human survival benefit from xenograft surrogates. Bound claims to model, dose, duration, and outcomes.

## References
1. Percie du Sert N, et al. ARRIVE guidelines 2.0. *PLoS Biol*. 2020. DOI: 10.1371/journal.pbio.3000410.
2. Bustin SA, et al. MIQE 2.0. *Clin Chem*. 2025. DOI: 10.1093/clinchem/hvaf043.
3. Livak KJ, Schmittgen TD. The 2−ΔΔCT method. *Methods*. 2001. DOI: 10.1006/meth.2001.1262.
4. Ritz C, et al. Dose-response analysis using R. *PLoS One*. 2015. DOI: 10.1371/journal.pone.0146021.
5. Kaplan EL, Meier P. Nonparametric estimation from incomplete observations. *JASA*. 1958. DOI: 10.1080/01621459.1958.10501452.
6. Weissgerber TL, et al. Beyond bar and line graphs. *PLoS Biol*. 2015. DOI: 10.1371/journal.pbio.1002128.
7. Gardner MJ, Altman DG. Confidence intervals rather than P values. *BMJ*. 1986. DOI: 10.1136/bmj.292.6522.746.
8. Macleod M, et al. The MDAR framework. *PNAS*. 2021. DOI: 10.1073/pnas.2103238118.
