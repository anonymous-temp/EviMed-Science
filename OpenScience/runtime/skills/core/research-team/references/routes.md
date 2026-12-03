# Routes

A question is answered by the first route that can answer it. You take the next route yourself; the person is asked
only after two routes are recorded blocked and nothing the platform holds answers it.

## 1. Your data (`own-data`)

What the person connected: the project's knowledge base (`kb_browse` to list and read, `kb_search` for passages) and
files in the workspace. Before analysing, compare each question's `needs` with what the data holds:
`mcp__evimed__dataset_semantics` for what the columns mean, a short script for the columns, types, missingness and the
unit of a row. Typical blocks, recorded at once:

- the exposure, the outcome or the time variables are not in the data;
- one row per admission where the question needs patients followed over time, or the reverse;
- too few events for the planned model (say how many, from a run);
- nothing was connected at all.

Record the block with `notebook.py blocked`. A finding of kind `null` about what the data lacks is useful to the person
(one is enough), but it names no question in `answers`: the question is still open. Then take the next route.

## 2. Public data (`public-data`)

- `mcp__evimed__data_source_catalog` — which sources are reachable, their licences and blockers.
- Trial results: `mcp__evimed__clinical_trial_search` to find trials, `mcp__evimed__clinical_trial_snapshot` for a registry
  record's posted results.
- The tables of published papers: `mcp__evimed__open_access_full_text`; numbers taken from a paper's table are data whose
  source is the DOI and the table number. Write them into a CSV with a script or by hand once, register it, and every
  later number comes from runs on it.
- GEO expression series, FAERS reports: see `references/engines.md`.
- Genetic associations and precomputed MR, variants, expression, pathways, cancer genomics, drug targets, population
  health: the ToolUniverse catalogue (`mcp__tooluniverse__grep_tools`, then `execute_tool`; `references/engines.md`
  lists what it covers). Keep each returned record as a file under `<dir>/data/` and register it; a provider that does
  not answer is that source blocked, and the next source in the catalogue is yours to try.

## 3. Literature and platform knowledge (`literature`)

`mcp__evimed__literature_search`, `mcp__evimed__guideline_search`, `mcp__evimed__frontier_search`, the knowledge base.

- What one paper reports is a `literature` finding with its source.
- What several papers say together is computed: extract each study's estimate into a data file and pool it (a run or
  `meta.dl`); the pooled number is `computed`, its studies are its data.
- A question about the person's own patients answered from the literature is answered for the population the
  literature studied. Say so in the finding; the question's answer for the person's data stays what it is.

## 4. Platform engines (`engine`)

See `references/engines.md`.

## 5. Simulation (`simulation`)

Only for questions about methods or designs. Never for a question about real patients or real experiments.

## Recording

- A route that cannot answer: `notebook.py blocked --question Q1 --route own-data --reason "…" --need "…"`.
- A route that did answer: the finding names the question in `answers`.
- Asking the person: `notebook.py ask --question Q1 --text "…" --need "…"`, written as one plain question they can answer
  in a sentence or with a file, saying what you tried. Then carry on with the other questions.
