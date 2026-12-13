# Qualifying a research release

This is an operator check on a version change. It never withholds a researcher's files or routes a conversation. Production uses the hosted DSH runtime, and an independent reviewer checks what a researcher can actually use.

## Acceptance contract for every upgrade

| Check | Evidence needed before serving traffic | Stop condition |
| --- | --- | --- |
| Identity and operations | Green CI for the exact commit, immutable manifests for both releases, verified images, runtime skills, configuration, backups and retained `previous` release | Missing or expired proof (>7 days), unverified dependencies, unavailable recovery |
| End-to-end completion | One fixed first brief for **each of the 12 public tools** on each version, real DeepSeek and disposable accounts, identical prompt, uploads, model and limits | Below 12/12 candidate deliveries (0 failures, >=1 file each), or a broken capture on either arm (no terminal record, incomplete artifact download, version drift, undeleted account) |
| Scientific usability | Independent inspection of candidate and baseline deliverables against each brief's positive checks and prohibitions (118 total), with recalculation and source trace | Any candidate tool with `usable !== true`, `criticalErrors > 0`, `passed(after) < passed(before) - 1` (`tolerance: 1`), or total `sum(after) < sum(before)` |
| Primary measure | Freeze one primary at registration: `delivery` (usable tools), `quality` (`sum(after) > sum(before)`), one `<tool-id>` (a check goes `false -> true` and `passed(after) > passed(before)`), `duration` (12/12 on both arms and median ratio `<= 0.90`), or `maintenance` (with non-empty `reason` for non-research fixes; requires non-regression without a gain) | Tie or loss under `delivery`, `quality`, `<tool-id>` or `duration` (`no-primary-gain`), missing `reason` on `maintenance`, or changed registration |
| Regression and cost | Paired ordinary `conversation`, `writing`, `files`, `spreadsheet`, `code` and `follow-up` controls within frozen latency and CNY limits | Missing controls, broken ordinary task, or breached budget |
| Recovery | Drain active work under a maintenance lease (or pass `--allow-active` without a lease), retain `previous`, verify readiness, receipt and UI walk after cutover | Restore `previous` with `--rollback` on critical failure and recheck readiness and workflows |

Baseline rows may fail in any way — zero files, a missing required output, an unverified capture or a time-out — and count as not usable for that tool. Only a broken capture itself (missing terminal record, incomplete artifact download, manifest drift or failed throwaway-account deletion) invalidates a baseline row. Retain all attempts, including failures, outside Git and the build context.

## Service checks on the Ali host

Probe the seven internal Compose services from the web network with `docker exec -i "$WEB_CONTAINER" node --input-type=module - --check-research-services < scripts/ops/research-services.mjs`. Each service must report `ready: true` and `serving !== false` without redirects or credentials, and `mr-agent` reports its active `sources` (`gwas_catalog`, `opengwas` or `gwas_catalog+opengwas`).

Before releasing an upgrade's maintenance lease, `host-release-switch.sh` tries the probe up to three times and requires `mr-agent` `sources` to match the three-way mode (`live`, `baseline`, `candidate`) recorded in the qualification report. A restart of the same release (`LIVE_TREE == TARGET_TREE`) treats the probe as a report, prints what is not ready and does not fail the restart. `--rollback` skips the probe.

## How to run it

Run from `OpenScience/` in fresh `077` working directories outside Git, using an isolated staging stack for the candidate arm.

1. Inspect standing briefs with `node scripts/ops/research-release.mjs checklist`. Write `protocol.json` (`{"primary":"delivery"}`, `{"primary":"quality"}`, `{"primary":"<tool-id>"}`, `{"primary":"duration"}`, or `{"primary":"maintenance","reason":"..."}`) and run `register` before any trial. The resulting `plan.json` fingerprints both full release manifests and `tolerance: 1`, and stays valid for 7 days.
2. Run each brief on each arm with `capability-acceptance.mjs --release-trial <40hex>` (passing identical `--inputs` where needed). `observeRelease` checks `/api/ready` before account creation and after deletion: an unhealthy `backup` check is admitted and recorded in `trial.json` (`redChecks`), matching switch item 10, while any other red check refuses the trial by name.
3. Place one run folder per tool under `baseline/` and `candidate/`, run `inspect` for hashes, write the private review JSON files (each with a non-empty `rationale`), and run `compare` then `verify`. The result object reports `decision`, `primary`, `why`, usable counts (`baseline`, `candidate`), total `checks` (`{before, after, total}`) and per-tool `tools` (`{before, after, total}`). Install only `plan.json` and `report.json` under `shared/ops-source-<NEW>/qualification/`.
4. Switch with `host-release-switch.sh`. A first deployment (no `current`) needs no incumbent manifest or qualification. Upgrades verify qualification and require `--maintenance-request-id=ID` (or `--allow-active` without a lease). `--plan` verifies qualification (and any named lease without releasing it), reports work in flight without refusing and restores `current`. `<previous-short> --rollback` needs no qualification, no live manifest of the broken tree and no answer from the broken release; it releases any leftover maintenance lease through the restored release once healthy (or prints the exact `docker exec` command that does) and mints the receipt.

```sh
gate=scripts/ops/research-release.mjs
node "$gate" register "$live" "$new" "$work/protocol.json" > "$work/plan.json"
# Run all 12 checklist rows on both releases (add --inputs where required):
node scripts/ops/capability-acceptance.mjs --base "$url" --release-trial "$revision" --capability "$tool" --brief "$brief"
node "$gate" inspect "$work/baseline"
node "$gate" inspect "$work/candidate"
node "$gate" compare "$work/baseline" "$work/candidate" "$work/reviews" "$work/plan.json" "$live" "$new" > "$work/report.json"
node "$gate" verify "$work/report.json" "$work/plan.json" "$live" "$new"
```

Private review files (`<tool-id>.json`, `general.json`, `cost.json`, `ci.json`) keep the same schema: `<tool-id>.json` carries `baseline`, `candidate`, boolean `before` and `after` arrays, `usable`, `criticalErrors` and `rationale`; `general.json` carries `independentReview`, `passed` and `rationale`; `cost.json` carries `withinBudget`, `mrSources` (`live`, `baseline`, `candidate`) and `rationale`; `ci.json` carries `revision`, `passed` and `rationale`.

## Five stages to production knowledge transfer

The scale target counts eligible public sources separately from independently verified procedures and beneficial deployments. The initial 13,083 full texts are development material. The 1,575 exposed reservations are ineligible. The 27 targeted readings contain 18 direct steps and nine adjacent examples. Neither a full-text archive nor an opened note measures a better answer. There is currently no promotion.

| Stage | Work and deliverable | Exit evidence |
| --- | --- | --- |
| 1. Build an independent corpus | Acquire public bodies directly from PMC and eligible OA journals. Use recent leading journals plus specialty, negative and replication strata. Deduplicate publications, trial families, overlapping cohorts and review references. Record version, license per body and supplement, source bytes, pointers and an exposure ledger. Reserve new families before reading. | Check the first 200 for rights, overlap and retrieval yield before expanding in audited batches. Re-read every pointer. Quarantine uncertain families, notices and unchecked attachments. Prove withdrawal propagation and repeat a correction check within 30 days. No EviMed full-text retrieval. Treat the reported 38 million records only as an inventory opportunity subject to separate rights and access. |
| 2. Prove usable methods | Start with topic selection, review, grants and Meta. Then cover statistics, MR, clinical synthesis and bibliometrics, followed by ADR, drug selection, comprehensive evaluation and off-label review. Extract a question, conditions, executed procedure, unsupported assumptions, counterexample, failure boundary and evidence pointers. Recompute quantities where possible. | Each proposed step has an independent review, a positive and a counterexample, exclusion tests, and a replay demonstrating which input and method actually ran. Track retrieval, delivery, opening, application and effect separately. Keep incomplete examples out of the candidate library. |
| 3. Confirm transfer | Freeze previously unseen families, answer keys, allowed methods, abstention and evidence rules before solving. Pair native DSH, current EviMed, matched raw reading, structured method and shuffled material with comparable context and spending. Include memory probes, temporal holdouts, contaminated-index canaries and blocked egress. | Use the existing rsi-paired-group-v5 registration, power analysis and fixed horizon. Require at least 25 independent groups per tested population and required slice, more if needed for power. Report missing attempts, uncertainty and false positives. Require a predeclared useful gain over incumbent and shuffled controls with no material regression in the native controls. Inconclusive families remain offline. |
| 4. Integrate behind a switch | Publish only reviewed, versioned procedures through a removable, default-off extension. Exercise shadow retrieval with authorized public test projects. Isolate tenants and preserve native behavior when the extension is off, stale, unavailable or withdrawn. | Successful signed release review, isolated rollout rehearsal, evidence trace from citation through execution to result, cost limits, revocation and tested rollback. An expired or retracted source must stop contributing immediately. |
| 5. Roll out per workflow | Start with approved internal accounts. Proposed exposure steps are 5%, 25% and 100% for qualified workflows only. Repeat the release battery and monitor success, scientific error, inappropriate refusal, time and cost. | Freeze cohort size and observation window before each expansion. Stop on critical errors, loss of traceability, operational failure or breached margins. Turn the extension off first, restore the retained release if necessary and requalify after repair. Full coverage requires evidence for every workflow separately. |

Use each tool's existing quality instrument. Check topic overlap at a dated cutoff, recall of known manuscript flaws, grant requirement citations, trial-level screening and extraction, statistical tolerance and method agreement, MR source matching and estimates, quotation fidelity, bibliometric counting units, signal-table recomputation, deterministic score derivation for both drug evaluation workflows, and label scope by jurisdiction and date. A successful task in one family cannot certify another.
