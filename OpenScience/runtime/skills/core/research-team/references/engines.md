# Platform engines

An engine is the platform's own implementation of a method or a whole pipeline. Where the platform has an engine for
the method — a pooled estimate (`meta.dl`), a disproportionality signal (`faers.signals`), a GEO differential expression,
an MR estimate — the number a finding states comes from the engine, and your own script is the check beside it: the
engine's receipt is what lets the result travel (an evidence card carries only engine-computed numbers). For anything
else write your own script. Either way the numbers come from a recorded run.

## Which engine for which need

| Need | Tool | Notes |
|---|---|---|
| Pool study-level effects (random effects, DerSimonian–Laird) | `mcp__evimed__research_calculate` method `meta.dl` | `inputPath` is a JSON file in the shape the tool's description states. A second implementation (R `metafor`, your own script) as a check is welcome: both are runs. |
| Disproportionality on a 2×2 table | `mcp__evimed__research_calculate` method `faers.signals` | Build the table from `mcp__evimed__adr_case_query` counts; the table file is data. |
| Adverse-event signals with their source evidence | `mcp__evimed__adr_signal_analysis` | Returns signals and where they came from. |
| A full pharmacovigilance analysis and report | `mcp__evimed__drug_safety_analysis` | Managed job (below). |
| Mendelian randomization on public summary statistics | `mcp__evimed__mendelian_randomization` | Managed job. When the source refuses (an expired access token, a missing trait), that is the engine route blocked: record it and take the next route. |
| A GEO series and two-group differential expression | `mcp__evimed__gene_expression_series`, then `mcp__evimed__gene_expression_differential` | Welch t-test with Benjamini–Hochberg; write "not limma" wherever the method is named. The series' capture directory is the data; register its files. |
| A new systematic review and meta-analysis from a topic | `mcp__evimed__meta_analysis` | Managed job, tens of minutes. Only when no usable review exists and the question needs one. Its included-studies table is data; its pooled numbers are engine results. |
| Publication networks and trends | `mcp__evimed__bibliometric_analysis`, or `research_calculate` `bibliometric.network` on records you hold | |
| Sample size, power, assurance, E-values, accrual | `mcp__evimed__research_calculate` `design.analytic`, `design.simulate`, `design.assurance`, `comparator.evalue`, `accrual.poisson_gamma`, `comparator.map_prior` | |
| Research directions on a topic | `mcp__evimed__research_topic_selection` | Only when the person asked for directions or the question is about where the gaps are. |
| A second review of a manuscript | `mcp__evimed__peer_review` | Never instead of the reviewer sub-agent. Record its report with `notebook.py note --by reviewer`. |

## Managed jobs

`action=start` returns a job id; `action=status` with `waitSeconds` waits for it. Poll until it is completed or failed,
doing other work between polls when there is some. A failed job is a result too: record the route blocked with the
error it gave. Never write down what the engine would probably have returned.

## Recording an engine result

1. Save the job's machine values to `<dir>/runs/Rk/results.json` exactly as the tool returned them — copied by a script
   from the tool's output or the job's result file, never retyped.
2. `notebook.py engine --dir … --id Rk --engine <method or tool name> --job <jobId> --results <dir>/runs/Rk/results.json
   [--input <files it read>] [--package <the directory the job wrote>] --purpose "…"`.
3. Findings bind their numbers to `Rk` and a key in that file, as for any run. An engine run is not re-run by
   `notebook.py rerun`; the engine's own receipt is its record.
