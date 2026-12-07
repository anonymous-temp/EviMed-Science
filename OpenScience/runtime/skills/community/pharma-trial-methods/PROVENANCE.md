# pharma-trial-methods

Vendored from https://github.com/rconsortium/pharma-skills at `4bd5632509a343a674d0762266f1cea9a6d382ad` (MIT). Reviewed 2026-12-07.

Screening: 书生·青囊 (uni-medical/Sage-Med-Harness at 55f66f2e, integrations/shusheng-qingnang/data/market-user-cards.json): only entries with the verdict 暂未发现风险, a formal and QA-eligible source, every quality score at least 2 and a mean of at least 3.0; then the platform's own fit (no key, connector or direct internet the runtime lacks, not a duplicate of a platform capability).

Methods taken (11), each an upstream skill directory with its SKILL.md renamed METHOD.md:

- `admiral`
- `admiral/admiral-adae`
- `admiral/admiral-adrs`
- `admiral/admiral-adsl`
- `admiral/admiral-adtte`
- `admiral/admiral-bds`
- `clinical-trial-simulation`
- `group-sequential-design`
- `rounding`
- `sdtm-oak`
- `statistical-reviewer`

Left out (1):

- `clinical-trial-ipd-sim` — 书生·青囊 verdict 需确认

Do not edit `methods/` in place — `pnpm vendor:community-skills` rewrites it from the pinned commit. Change
`runtime/skills/community/sources.json` instead. SKILL.md is ours; only its method table is generated.

The R Consortium's pharma skills: ADaM derivations with admiral (ADSL, ADAE, ADTTE, ADRS, BDS), SDTM with sdtm.oak, group sequential design, clinical trial simulation, a statistical reviewer and regulatory rounding rules. Industry-standard clinical programming the platform had no method for.
