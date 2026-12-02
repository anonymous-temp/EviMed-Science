# Full manuscript

Written from the notebook's findings with `--format manuscript`. Every result number is a `{{n:…}}` reference rendered from a run; figures are the recorded figures, as Markdown images with paths relative to the manuscript.

## Start
- Fix one primary question, population/model, design, outcome, and numerical result. Label analyses pre-specified, post hoc, or exploratory.
- Follow the named journal’s article type and limits; otherwise use neutral formatting and defaults below.
- **Language:** Chinese when the person writes in Chinese and names no journal; otherwise English. Never invent data, citations, approvals, contributions, funding, conflicts, or disclosures.

## IMRaD
- **Introduction:** State what is known, the precise gap, and its importance. End with objective, design, and hypothesis/estimand; avoid a general review.
- **Methods:** Specify design, setting, participants/model, eligibility, exposure/intervention/comparator, outcomes, sample size, data provenance, statistical model, confounding/replicate structure, missing data, multiplicity, sensitivity analyses, ethics, and protocol/analysis-plan deviations.
- **Results:** Follow Methods order: flow, analysed `n`, follow-up, missingness; then primary effect with 95% CI and absolute/relative measures where meaningful; then secondary/sensitivity results. Do not interpret or transcribe every table entry.
- **Discussion:** Lead with the result and precision; compare directly relevant evidence; treat mechanisms as hypotheses unless demonstrated; address limitations and bounded implications. Conclude no more strongly than the design permits.

## Design-specific requirements
| Study | Methods add | Results add | Guardrail |
|---|---|---|---|
| Observational | Dates/source population, time zero/follow-up, definitions, confounder rationale, bias/missing-data handling | Flow, baseline/missingness by exposure, events/person-time, unadjusted/adjusted and sensitivity estimates | Association ≠ causation; address residual confounding, selection, measurement error, reverse causality. |
| Trial re-analysis | Original registration/protocol/SAP, data provenance, original/new estimands and populations, all changes | Reproduce original primary result, then new effects/CIs, missingness and interaction tests | Preserve randomisation/intention-to-treat; label secondary/post hoc aims. |
| Meta-analysis | Protocol/registration, full searches/dates, selection/extraction, risk of bias, effect model, heterogeneity/small-study methods | PRISMA flow, study characteristics/bias, forest plot with CIs, heterogeneity and sensitivity results | Never pool incomparable estimands; small-study effects do not prove publication bias. |
| Prediction | Development/validation cohorts, outcome/horizon, predictors, events/sample size, missingness, tuning, resampling/external validation | Usable full model, discrimination/calibration CIs, optimism-corrected and external performance | Training performance is not validation; discrimination alone is not clinical benefit. |
| Laboratory | Experimental-unit hierarchy, model provenance, interventions, randomisation/blinding, normalization, exclusions | Biological `n`, every point, effects/CIs, original images/full blots | In vitro activity ≠ clinical efficacy; one cell line ≠ general mechanism. |

## Reporting checklist
Complete the official checklist with page/line locations and attach it as required. Use relevant extensions and the journal-requested version. A checklist shows reporting completeness, not low bias.

| Study/report | Guideline |
|---|---|
| Cohort, case-control, cross-sectional | **STROBE** [1] |
| Routinely collected health data | **RECORD** + STROBE [2] |
| Randomised trial/secondary analysis | **CONSORT 2025**, relevant items [3] |
| Trial protocol | **SPIRIT 2025** [4] |
| Systematic review/meta-analysis | **PRISMA 2020** [5] |
| Prediction model, regression or AI | **TRIPOD+AI** [6] |
| Diagnostic accuracy | **STARD 2015** [7] |
| Animal research | **ARRIVE 2.0**, Essential 10 [8] |
| Case report | **CARE** [9] |
| Target trial emulation | **TARGET** + STROBE/RECORD as applicable [10] |
| Health economic evaluation | **CHEERS 2022** [11] |

## Title and abstract
Name design, population, and exposure/intervention in the title; avoid causal or promotional wording. Use journal headings or **Background, Methods, Results, Conclusions**. Give design, data source/setting, dates, sample size, primary outcome/model, analysis, and primary numerical result with denominator and 95% CI. Add registration ID where applicable. Never use P values alone or introduce a conclusion absent from Results.

## Tables and figures
- **Table 1:** Baseline characteristics by exposure/randomised group, with denominators and missing counts. Do not baseline-significance-test randomised groups or select confounders by baseline P values.
- **Main results:** Rows are outcomes/contrasts; columns give analysed `n`/events, summaries, unadjusted/adjusted effects, 95% CIs, and exact P values where needed. Footnote covariates, scales, references, multiplicity, and abbreviations.
- Do not duplicate values across text/tables/figures; supplement full output and sensitivity grids.
- Give each figure **one message** (flow, effect, trajectory, forest plot, calibration). Use direct labels and accessible colours; avoid distorting axes.
- Make legends stand alone: design/groups, biological `n`, point/error definitions (SD, IQR, SE, CI), tests/adjustments, abbreviations, symbols/colours, scale bars, and data source.

## Reference list
The guideline citations in this file are for your orientation; a manuscript cites a record only after a search tool returned it in this research.
Cite only records actually retrieved and checked; never cite unread work via another paper. Verify bibliographic fields and identifiers. Default to **Vancouver numbered style** in first-appearance order, with matching in-text numbers and DOI or PMID on every reference. Use `(DOI to verify)` rather than guessing; remove unverifiable or unused records.

## Reproducibility
Methods must state data source, accession/URL where allowed, release/version and access date; raw-to-analysis flow; variable definitions/transformations; protocol/SAP access and deviations; software/package versions; analysis entry point; seeds/RNG streams for stochastic steps; and material environment details.

Add a genuine code-availability statement with repository/access conditions or restrictions. “Available on request” requires the person’s decision. Supply a data dictionary and runnable code where allowed; never expose restricted data.

## Limitations and statements
For each limitation, name the affected estimate, bias mechanism, likely direction, and mitigation. Address residual bias, missingness/attrition, multiplicity, precision, assumptions, and external validity as applicable; do not use boilerplate to excuse avoidable choices.

Leave placeholders; never infer “none”:
- **Data availability:** `[AUTHOR TO COMPLETE: repository/accession or access conditions and restrictions.]`
- **AI use:** `[AUTHOR TO COMPLETE: tool/model/version, tasks, human review, journal disclosure.]`
- **Funding:** `[AUTHOR TO COMPLETE: funders, grants, funder role.]`
- **Conflicts:** `[AUTHOR TO COMPLETE: disclosures for every author.]`
- Request ethics/consent or animal approval, registration, author contributions, and acknowledgements as applicable.

## Length and audit
Defaults: 3,500–5,000 main-text words, 250–300-word abstract, 4–6 main displays, 30–60 references; move reproducibility detail to a supplement. Match objectives to methods/results, numbers to analysis outputs, and claims to design. Check placeholders, checklist locations, links, and DOI/PMID resolution.

## References
1. von Elm E, et al. The STROBE statement. *Lancet*. 2007;370:1453–1457. DOI: 10.1016/S0140-6736(07)61602-X.
2. Benchimol EI, et al. The RECORD statement. *PLoS Med*. 2015;12:e1001885. DOI: 10.1371/journal.pmed.1001885.
3. Hopewell S, et al. CONSORT 2025 statement. *BMJ*. 2025;389:e081123. DOI: 10.1136/bmj-2024-081123.
4. Chan AW, et al. SPIRIT 2025 statement. *BMJ*. 2025;389:e081477. DOI: 10.1136/bmj-2024-081477.
5. Page MJ, et al. PRISMA 2020 statement. *BMJ*. 2021;372:n71. DOI: 10.1136/bmj.n71.
6. Collins GS, et al. TRIPOD+AI statement. *BMJ*. 2024;385:e078378. DOI: 10.1136/bmj-2023-078378.
7. Bossuyt PM, et al. STARD 2015. *BMJ*. 2015;351:h5527. DOI: 10.1136/bmj.h5527.
8. Percie du Sert N, et al. ARRIVE guidelines 2.0. *PLoS Biol*. 2020;18:e3000410. DOI: 10.1371/journal.pbio.3000410.
9. Gagnier JJ, et al. The CARE guidelines. *BMJ Case Rep*. 2013;2013:bcr2013201554. DOI: 10.1136/bcr-2013-201554.
10. Cashin AG, et al. Transparent reporting of observational studies emulating a target trial: the TARGET statement. 2025. (DOI to verify)
11. Husereau D, et al. CHEERS 2022 statement. *BMJ*. 2022;376:e067975. DOI: 10.1136/bmj-2021-067975.
