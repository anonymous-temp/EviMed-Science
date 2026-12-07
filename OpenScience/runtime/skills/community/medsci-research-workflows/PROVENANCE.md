# medsci-research-workflows

Vendored from https://github.com/aperivue/medsci-skills at `d7df5142971efe58ef40b1986711fabc50ebc6ec` (MIT). Reviewed 2026-12-07.

Screening: 书生·青囊 (uni-medical/Sage-Med-Harness at 55f66f2e, integrations/shusheng-qingnang/data/market-user-cards.json): only entries with the verdict 暂未发现风险, a formal and QA-eligible source, every quality score at least 2 and a mean of at least 3.0; then the platform's own fit (no key, connector or direct internet the runtime lacks, not a duplicate of a platform capability).

Methods taken (27), each an upstream skill directory with its SKILL.md renamed METHOD.md:

- `skills/academic-aio`
- `skills/architecture-zoo`
- `skills/batch-cohort`
- `skills/calc-sample-size`
- `skills/check-reporting`
- `skills/cross-national`
- `skills/define-variables`
- `skills/deidentify`
- `skills/design-ai-benchmarking`
- `skills/design-study`
- `skills/explainability`
- `skills/fill-icmje-coi`
- `skills/fill-protocol`
- `skills/find-journal`
- `skills/generate-codebook`
- `skills/mllm-eval`
- `skills/model-card`
- `skills/model-evaluation`
- `skills/model-scaffold`
- `skills/model-sourcing`
- `skills/model-validation`
- `skills/polish-language`
- `skills/preprocess-imaging`
- `skills/profile-imaging`
- `skills/radiomics-ml`
- `skills/replicate-study`
- `skills/review-paper`

Left out (23):

- `skills/add-journal` — writes into the skill's own journal library, which is read-only in the runtime image
- `skills/analyze-stats` — the platform's statistical-analysis capability and the medical-statistics-r pack cover this
- `skills/author-strategy` — its scripts fetch PubMed directly; the runtime has no direct internet
- `skills/clean-data` — 书生·青囊 quality scores [3, 3, 4, 3, 1]: a score below 2
- `skills/find-cohort-gap` — scans the literature from its own script over the network; research-topic-selection is the platform workflow for this
- `skills/fulltext-retrieval` — its scripts download PDFs from Unpaywall/PMC/OpenAlex directly; the runtime has no direct internet (the platform fetches full text through its public-source gateway)
- `skills/grant-builder` — the platform's research-grant-development capability is the workflow for this
- `skills/intake-project` — scaffolds its own project-memory files; the platform keeps project memory itself
- `skills/lit-sync` — syncs to Zotero and Obsidian, neither of which the runtime reaches
- `skills/ma-scout` — needs the Consensus, Scholar Gateway and bioRxiv connectors and an NCBI key; the platform's own literature tools do this
- `skills/make-figures` — needs a Gemini API key
- `skills/manage-project` — needs a Zotero API key
- `skills/manage-refs` — needs a Zotero API key
- `skills/meta-analysis` — the platform's meta-analysis capability is the workflow for this
- `skills/obsidian-paper-vault` — 书生·青囊 quality scores [3, 4, 3, 3, 1]: a score below 2
- `skills/orchestrate` — routes between this bundle's slash commands; the pack index does that job here
- `skills/peer-review` — the platform's peer-review capability is the workflow for this
- `skills/present-paper` — 书生·青囊 quality scores [2, 3, 4, 4, 1]: a score below 2
- `skills/search-lit` — drives a PubMed connector this composition does not mount; the platform's own literature search does this
- `skills/uncertainty-imaging` — 书生·青囊 quality scores [3, 4, 4, 4, 1]: a score below 2
- `skills/verify-refs` — its scripts call PubMed and CrossRef directly; the runtime has no direct internet (the platform verifies references through its own gateways)
- `skills/write-paper` — the platform's manuscript-support capability is the workflow for this
- `skills/write-protocol` — 书生·青囊 quality scores [2, 4, 3, 3, 1]: a score below 2

Do not edit `methods/` in place — `pnpm vendor:community-skills` rewrites it from the pinned commit. Change
`runtime/skills/community/sources.json` instead. SKILL.md is ours; only its method table is generated.

Medical-research workflows the platform's own capabilities do not cover: reporting-guideline checks (49 guidelines), study design and AI-benchmark design reviews, de-identification of clinical data, codebooks and variable definitions, journal matching, cohort replication and batch analyses, imaging-AI model cards, validation and evaluation, and ICMJE/IRB form filling.
