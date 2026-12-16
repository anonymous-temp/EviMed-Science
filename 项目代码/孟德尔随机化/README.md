# Mendelian Randomization Service

Python 服务默认使用 DeepSeek V4 的两档模型路由：意图、翻译和实体提取使用 Flash，科研推理、结果解读和报告生成使用 Pro。

## 本地配置

直接在项目原有的 `.env` 中配置：

```dotenv
DEEPSEEK_API_KEY=your_key
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_FLASH_MODEL=deepseek-v4-flash
DEEPSEEK_PRO_MODEL=deepseek-v4-pro
```

Keep `.env` local and untracked. Commit only `.env.example`; each deployment
must inject its own credentials.

## 启动与验证

```bash
python -m pytest tests/test_deepseek_routing.py -q
python -m compileall mr_agent evimed_runner.py
```

## Local summary-statistics analysis

`mr_agent.tools.mr_executor.run_mr_local` accepts paired `DataSource` objects.
Local exposure files use OpenGWAS LD clumping by default. A failed clumping
request stops analysis; it never silently substitutes unselected instruments.

For an already selected instrument set, set `instruments_preclumped=True` and
provide `clumping_provenance` identifying the source and its selection method.
This is a declared input property, not independent LD verification. The engine
records it in `instrument-selection.json` and the report states that LD was not
rechecked. Two local files in this mode require no OpenGWAS API request. The
hosted MCP accepts paired `exposureSource` / `outcomeSource` objects. The adapter
binds uploaded workspace-relative CSV/TSV files at admission, safely reopens them
in its worker and supplies standard-column job copies plus
`mendelian-randomization-inputs.json` to the fixed runner. The isolated adapter worker sends the authoritative preparation snapshot through
an anonymous pipe, and publishes artifacts through held directory descriptors.
The runner checks the manifest against that authority before and after analysis;
the editable manifest itself is never the trust root. Uploaded source objects
require the isolated hosted adapter; the same-container MCP fallback retains
legacy text requests only.
Explicit column mappings and boolean clumping declarations are required; a
bidirectional no-JWT analysis needs independent preclumped declarations and
provenance for both roles. Original uploads are preserved.

MR-PRESSO permutation bounds are represented by `presso_global_pval` together
with `presso_global_pval_relation` (`=` or `<`); consumers must preserve that
relation instead of rendering an upper bound as an exact p-value. Radial MR
reports the heterogeneity Q-test probability and the number of outlier rows,
not the causal-effect probability or the number of data-frame columns.

Each pair checkpoints its primary estimates and summary before sensitivity
analysis. The default 900 s R limit includes up to 120 s for MR-PRESSO and
60 s per other optional stage. Shorter limits scale these budgets down.
Stage timeouts appear in `skipped_analyses`. R checks elapsed time at interrupt
points, so a blocking native call can still reach the outer deadline.
On that deadline, `mr_r_timeout` accompanies a partial result if this attempt
produced a valid summary or primary estimates. Retry in a fresh directory to
keep those files. The executor also excludes unchanged outputs from earlier runs.

Hosted MR queue authority lives under the project's protected
`.openscience/mr-jobs` metadata, outside the customer's workspace/runtime mounts.
It is scoped to the authenticated account, project, active workspace and private
generation. Workspace JSON files are never imported as accepted queue records.
The original request, input bindings and source evidence are immutable; ordinary
status reads the same protected record. Account/project deletion removes this
metadata with the existing project tree.

Hosted OpenGWAS readiness (`opengwas_credential_state` and
`require_admission_credential` in `evimed_local_inputs.py`, used by the
adapter): a missing JWT, or one whose `exp` claim has passed, makes the
adapter's `/health` report `ready: false` with an `opengwas` block while
`serving` stays true (the container healthcheck reads `serving`). `capabilities`
returns a warning naming the block, and `start` refuses legacy remote text and
any OpenGWAS source with `mr_input_remote_auth_required` ("blocked: OpenGWAS
token missing") before a job exists. The researcher's own token (resolved from
the control plane) is judged before the deployment's, the same precedence the
worker applies. Two local files with declared preclumped instruments need no
token.

## Token-free GWAS Catalog sources

`exposureSource` and `outcomeSource` may both be
`{"type": "gwas_catalog", "accession": "GCST..."}` (or `"pubmedId"` for a
paper with exactly one study with full summary statistics; forward only, one
direction per job). `mr_agent/tools/open_sumstats.py` resolves each study
through the GWAS Catalog REST API v2 and reads its harmonised file from EBI FTP:
a bgzip file with a tabix index is read variant by variant with HTTP Range
requests; any other file is read once (`EVIMED_MR_OPEN_STREAM_MAX_BYTES`,
default 512 MiB): when EBI states its size and serves ranges it is fetched as
parallel byte ranges (`EVIMED_MR_OPEN_FETCH_WORKERS`, default and at most 16;
`EVIMED_MR_OPEN_FETCH_CHUNK_BYTES`, default 2 MiB, 64 KiB–64 MiB) into a spool
file on the `EVIMED_MR_OPEN_CACHE_DIR` volume (else the temp directory, only
where the whole file fits), each range checked against its `Content-Range` and
retried on its own from its first missing byte, then parsed and deleted; jobs
that need the same file at the same time share one download (`EVIMED_MR_OPEN_SPOOL_WAIT_SECONDS`, default
3600). Otherwise — no stated size, no room, ranges not honoured — it is streamed
as before, and the read record's `rangedSkipped` says why. Exposure instruments are the variants at p < 5e-8, clumped by
PLINK 1.9 (r² < 0.001, 10,000 kb) when `EVIMED_MR_LD_BFILE` (and a `plink` on
PATH or `EVIMED_MR_PLINK_BIN`) name a local LD reference, otherwise pruned to
the most significant variant per 10,000 kb window; `instrument-selection.json`
says which. The outcome rows for the same variants are read; a missing variant
is dropped, never proxied. The rows analysed are published as
`inputs/open-*.csv`, every URL and count in
`mendelian-randomization-open-sources.json`, and the analysis runs on the
existing local path, replay package included. `EVIMED_MR_OPEN_CACHE_DIR` keeps
what a scan found for the next job on the same study.
EBI is read direct. Measured from the Beijing production host on 2026-11-29,
one connection to ftp.ebi.ac.uk moves about 30 KB/s and sixteen together about
500 KiB/s, so whole-file ranges and tabix positions are both read sixteen at a
time. `EVIMED_MR_OPEN_HTTP_TIMEOUT_SECONDS` (default 60) bounds a silence on a
connection, not how long a slow answer takes.
The adapter reports
`ready` with `openDataSources: ["gwas_catalog"]`; the `opengwas` block still
says whether OpenGWAS itself is usable.

## Portable local analysis replay

Paired local inputs with a declared-preclumped exposure produce an explicit
`analysis-data/<pair>/replay/` package in the fixed runner's returned artifacts.
It contains the exact CSV bytes used for analysis, the generated `analysis.R`
from the existing statistical template, and `run.R`, which is also the entry
executed in the original run. No remote extraction script is published.

`options.json` records column mappings, requested thresholds, the first threshold
actually used by the local engine, supplied instrument-selection declarations,
and the random seed. `run_mr_local(..., seed=73421)` uses that default seed before
analysis; callers may explicitly choose another nonnegative R integer seed.
`observed-environment.json` records the observed R version, platform, package
versions, RNG kinds and TwoSampleMR method/parameter defaults. The manifest
records byte counts, SHA-256 and MD5 digests of package files and original
outputs. Digests detect changes; they are not signatures or independent source
verification. The hosted input manifest and its original-upload provenance
remain separate and unchanged.

Copy the whole replay directory to a clean location, then run:

```bash
Rscript --vanilla run.R
```

The command also works with a path to `run.R` from another working directory.
It verifies package file digests and writes a new `results/` directory beside
the entry; it refuses to overwrite an existing `results/`. No Python service,
model, OpenGWAS JWT or network request is required. R and the recorded packages
must already be installed and discoverable by R (use `R_LIBS_USER` if needed).
Core dependencies are TwoSampleMR, ieugwasr, jsonlite and their dependencies;
The single-exposure MR-PRESSO implementation runs in base R using the replay seed.
RadialMR and MendelianRandomization enable the corresponding optional analyses. Use the recorded versions and platform to compare
seed-sensitive results. Version differences are reported with a warning and a
new environment receipt; unavailable sensitivity methods remain explicit skips.

This package covers local analysis of the supplied instrument set, including
the existing harmonization, primary methods and sensitivity analyses. It does
not independently verify LD selection, reproduce remote or mixed-source
extraction, establish cohort independence, or regenerate the model-written
manuscript. A reverse-direction package requires its exposure to have its own
preclumped declaration and provenance. Only claim a delivered replay package
when its complete manifest and files appear in the returned artifacts.
