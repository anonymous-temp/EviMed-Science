# medical-statistics-r

Vendored from https://github.com/leigao0203/r-medical-statistics-skills at `68d54b7d661a00bbfc84f5986198cf325b95abaa` (CC-BY-SA-4.0 (statistics methods) AND MIT (quarto-report and r-script)). Reviewed 2026-12-07.

Screening: 书生·青囊 (uni-medical/Sage-Med-Harness at 55f66f2e, integrations/shusheng-qingnang/data/market-user-cards.json): only entries with the verdict 暂未发现风险, a formal and QA-eligible source, every quality score at least 2 and a mean of at least 3.0; then the platform's own fit (no key, connector or direct internet the runtime lacks, not a duplicate of a platform capability).

Methods taken (48), each an upstream skill directory with its SKILL.md renamed METHOD.md:

- `advanced-stats/ancova`
- `advanced-stats/anova-attention`
- `advanced-stats/cluster`
- `advanced-stats/discriminant`
- `advanced-stats/factor-analysis`
- `advanced-stats/gee`
- `advanced-stats/latent-profile-analysis`
- `advanced-stats/log-linear`
- `advanced-stats/logistic-reg`
- `advanced-stats/multi-anova`
- `advanced-stats/multi-reg`
- `advanced-stats/multilevel`
- `advanced-stats/partial-canonical`
- `advanced-stats/pca`
- `advanced-stats/pca-reg`
- `advanced-stats/pca-vis`
- `advanced-stats/poisson-nb-reg`
- `advanced-stats/recoding`
- `advanced-stats/repeated-anova`
- `advanced-stats/sphericity`
- `advanced-stats/structural-eq`
- `advanced-stats/survival`
- `advanced-stats/survival-vis`
- `basic-stats/anova`
- `basic-stats/chisq`
- `basic-stats/cochran-armitage`
- `basic-stats/correlation`
- `basic-stats/discrete-distrib`
- `basic-stats/nonparametric`
- `basic-stats/randomization`
- `basic-stats/roc`
- `basic-stats/sample-size`
- `basic-stats/stat-plot`
- `basic-stats/three-line-table`
- `basic-stats/tidy-stats`
- `basic-stats/ttest`
- `literature-stats/fine-gray`
- `literature-stats/p-for-trend`
- `literature-stats/polynomial`
- `literature-stats/ps-matching`
- `literature-stats/ps-stratification`
- `literature-stats/ps-weighting`
- `literature-stats/spline-reg`
- `literature-stats/subgroup-analysis`
- `literature-stats/subgroup-forest`
- `literature-stats/subgroup-onecode`
- `quarto-report`
- `r-script`

Left out (1):

- `advanced-stats/hotelling-t2` — 书生·青囊 quality scores [1, 3, 4, 3, 5]: a score below 2

Do not edit `methods/` in place — `pnpm vendor:community-skills` rewrites it from the pinned commit. Change
`runtime/skills/community/sources.json` instead. SKILL.md is ours; only its method table is generated.

Forty-eight R recipes for the statistics clinical papers use most — t tests to SEM, Table 1, survival, competing risks, propensity scores, RCS, subgroup forests — written for Chinese medical researchers, each a short method with runnable code. One catalogue line instead of forty-eight; the model reads the index only when a statistical question in R comes up.
