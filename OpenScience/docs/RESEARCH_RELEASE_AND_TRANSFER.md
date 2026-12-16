# Qualifying a research release

This is an operator check on a version change. It never withholds a researcher's files or routes a conversation. Production uses the hosted DSH runtime, and an independent reviewer checks what a researcher can actually use.

## Acceptance contract for every upgrade

| Check | Evidence needed before serving traffic | Stop condition |
| --- | --- | --- |
| Identity and operations | Green CI for the exact commit, immutable manifests for both releases, verified images, runtime skills, configuration, backups and retained `previous` release | Missing or expired proof (>7 days), unverified dependencies, unavailable recovery |
| End-to-end completion | One fixed first brief for **each of the 12 public tools** on each version, real DeepSeek and disposable accounts, identical prompt, uploads, model and limits | A candidate delivery failure on a tool the baseline delivered cleanly, no candidate files, or a broken capture on either arm (no terminal record, incomplete artifact download, version drift, undeleted account) |
| Scientific usability | Independent inspection of candidate and baseline deliverables against each brief's positive checks and prohibitions (118 total), with recalculation and source trace | Any candidate tool with `usable !== true`, a critical error the baseline answer to the same brief does not also make (`newCriticalErrors > 0`; owner ruling 2026-12-14, shared ones are counted as `sharedCriticalErrors` and go to the repair list), `passed(after) < passed(before) - 1` (`tolerance: 1`), or total `sum(after) < sum(before)` |
| Primary measure | Freeze one primary at registration: `delivery` (usable tools), `quality` (`sum(after) > sum(before)`), one `<tool-id>` (a check goes `false -> true` and `passed(after) > passed(before)`), `duration` (12/12 on both arms and median ratio `<= 0.90`), or `maintenance` (with non-empty `reason` for non-research fixes; requires non-regression without a gain) | Tie or loss under `delivery`, `quality`, `<tool-id>` or `duration` (`no-primary-gain`), missing `reason` on `maintenance`, or changed registration |
| Regression and cost | Paired ordinary `conversation`, `writing`, `files`, `spreadsheet`, `code` and `follow-up` controls within frozen latency and CNY limits | Missing controls, broken ordinary task, or breached budget |
| Recovery | Drain active work under a maintenance lease (or pass `--allow-active` without a lease), retain `previous`, verify readiness, receipt and UI walk after cutover | Restore `previous` with `--rollback` on critical failure and recheck readiness and workflows |

Baseline rows may fail in any way — zero files, a missing required output, an unverified capture or a time-out — and count as not usable for that tool. Only a broken capture itself (missing terminal record, incomplete artifact download, manifest drift or failed throwaway-account deletion) invalidates a baseline row. When both observed runs fail delivery on the same tool, `sharedDeliveryFailures` lists it for repair. Independent candidate usability, critical errors, quality and the registered gain are still checked. Retain all attempts, including failures, outside Git and the build context.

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

Private review files (`<tool-id>.json`, `general.json`, `cost.json`, `ci.json`) keep the same schema: `<tool-id>.json` carries `baseline`, `candidate`, boolean `before` and `after` arrays, `usable`, `criticalErrors` (candidate), `criticalErrorsBefore` (baseline), `newCriticalErrors` (candidate errors with no counterpart on the baseline; at most `criticalErrors`, and the shared remainder at most `criticalErrorsBefore`) and `rationale`; `general.json` carries `independentReview`, `passed` and `rationale`; `cost.json` carries `withinBudget`, `mrSources` (`live`, `baseline`, `candidate`) and `rationale`; `ci.json` carries `revision`, `passed` and `rationale`.

## Five stages to production knowledge transfer

What the pilot of 2026-12-13 measured decides the shape. A method note mounted as an optional file was opened on six of
eight absolute-risk tasks and one of eight reporting tasks, and on the first two rounds not once in twenty-four answers:
knowledge that waits to be opened is mostly not used. Each stage below therefore ends in something a tool already reads or
runs, and the proof of value is the release battery itself, not a separate set of small problems.

| Stage | Work and deliverable | Exit evidence |
| --- | --- | --- |
| 1. Corpus | Public full texts taken directly from PMC and open-access journals (13,083 archived for 2022–2026, 65 journals; version, licence, source bytes and trial family recorded). No EviMed full-text retrieval. A blind set is drawn by publication date after the development archive's freeze, at evaluation time; the 1,575 reservations of the first plan were exposed through registry numbers and are not used. | Every archived body re-reads to its recorded hash; holds are excluded by name; the blind set shares no family with what was read. |
| 2. Condensation | `evals/research-knowledge`: one model call per article returns a card (design, question, units, methods, findings, limitations, open problems, pitfalls, applicable tools) and code keeps only items whose quotation is in the article and whose numbers are in the quotation. Cards are aggregated across articles into method, pitfall and open-problem objects counted by study family, never by report, with an atlas per research tool and a searchable index. | Coverage by journal and year, drop rates per kind, cost per article, the share of cards with no surviving item; a reader's sample of fifty objects against their sources with the error rate stated. |
| 3. Placement | Each kind of knowledge goes where it is read or run: a recurring procedure and the conditions under which leading journals applied it into that tool's own skill text (short, positive, measured for its prompt cost); a quantity that can be computed into a deterministic check or calculator; open problems, conflicts and pitfalls into a read-only retrieval tool the topic, grant and review workflows call as a step of their procedure; every counterexample into the tool's evaluation cases. Nothing is delivered as an optional file. | For each placement, the trace of a real run that used it (the tool call, the check's output, the skill passage in context) and a paired case that fails without it. |
| 4. Verification | The release battery: the same first brief per tool on the serving release and on the candidate, graded on the tool's rubric by a reviewer who did not write the change, plus briefs drawn from the blind set for the tools a placement targets. Native DSH stays the control for ordinary work. | The gate's own decision (`research-release.mjs`): twelve independent usability passes, no new delivery loss or critical error, no tool more than one check worse, the frozen primary improved. A placement that shows no gain is withdrawn, not kept on hope. |
| 5. Release and upkeep | Each placement ships with the ordinary release behind its tool's switch and can be turned off alone; a staged percentage rollout is not used at the platform's present scale. The archive grows by date; a correction, retraction or new version of a source marks every object that quotes it and queues it for re-reading. | After the switch the affected workflows are run again on production; the switch that turns a placement off is exercised; one source change is followed through to the objects it touches. |

A count of archived articles, of cards or of objects is a count of material, not of benefit: only stage 4 measures a better
answer. Private research, patient records and users' work never enter the archive or the lab.

Where it stood on 2026-12-13 (measured):

- Stage 1: 13,083 articles; registration identifiers in each article's own front matter, abstract and methods join
  13,019 archive families into 12,989 (`families.py`; identifiers seen only in the discussion or references are not used).
- Stage 2: 13,073 of 13,083 articles carded with `deepseek-flash` (10 failed after one retry), 136.2M prompt and 34.0M
  completion tokens, CNY 267 at the weekend half price; code dropped 0.29% of items whose quote was not in the article,
  1.83% whose numbers were not in the quote and 3.63% of malformed ones. An independent reader's 50-object sample of the
  first condensation found every quote verbatim and methods and pitfalls well grouped, but wrong tool tags in 23/50,
  topic grab-bags for 16 of 17 open problems and same-trial reports counted as separate families. After the fixes the
  archive condenses into 211,568 tool-independent objects (open problems one per statement); a re-audit is still owed.
- Stage 3: `research_knowledge_search` (bundle builder in bounded memory, evidence-adapter route, MCP tool) granted to
  topic selection, grant development and peer review with one procedure step each; the snapshot (596 MB for the full
  archive) lives in its own volume outside the data volume's backups. Not yet released.
- Stage 4: the time split puts 11,976 cards before 2026-07-01 into development and 1,087 later ones, with no family in
  common, into the blind pool; `blind/` draws 18 blind briefs (8 topic selection, 6 peer review on manuscripts with their
  own limitations removed, 4 grant) with separate gold. The evaluation candidate reads a development-only snapshot
  (192,390 objects); production would read the full one. No paired run yet.
- Stage 5: not started.
