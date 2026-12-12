// A deployment knob that cannot reach the process it configures.
//
// The web service passes environment item by item — there is no env_file on it
// — so a variable absent from that list is absent from the container no matter
// what .env says. Two load-bearing ones were missing, and both fail in the
// shape this codebase keeps meeting: nothing happens, and nothing says so.
//
//   OPEN_SCIENCE_RUNTIME_KERNEL was the kernel rollback lever, and it is the
//   reason this file exists: with the shipped default `dsh`, setting it back in
//   .env and restarting would have left the deployment on DSH, reported
//   success, and told the operator that rolling back did not help — the worst
//   possible answer to get mid-incident. The lever is gone with the kernel it
//   led to, and the variable is refused by name; the property outlived both.
//
//   OPEN_SCIENCE_SAAS_PROFILE_UNCONFIGURED declares, one at a time, the
//   surfaces this deployment has chosen not to configure. Undeliverable, it
//   leaves readiness red with exactly the same four items it was red with
//   before, so the declaration reads as having been rejected.
//
// The value-less form (`KEY:`) is deliberate and was verified against the
// deployment host's own Compose: set in .env it passes the value through, and
// unset it is absent from the container rather than empty. `${KEY:-}` would
// deliver an empty string, which `Number("")` turns into 0 and a validating
// parser turns into a startup failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { loadConfig } from "../src/config.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const deployDir = path.join(repoRoot, "deploy/web");

/** Variables the deployment sets for a host-side ops script, which never enters
 *  a container. The exemption names the script, and the test reads that script:
 *  an entry that stops being true stops protecting anything. */
const hostSideOnly = {
  OPEN_SCIENCE_RESULT_REPLAY_IMAGE_ID: "scripts/ops/result-replay-deployment.mjs",
  OPEN_SCIENCE_VCR_BACKUP_DIR: "scripts/ops/vcr-backup.mjs",
  OPEN_SCIENCE_VCR_BACKUP_ENABLED: "scripts/ops/vcr-backup.mjs",
  OPEN_SCIENCE_VCR_BACKUP_MAX_SETS: "scripts/ops/vcr-backup.mjs",
  OPEN_SCIENCE_VCR_JOBS_VOLUME: "scripts/ops/vcr-backup.mjs",
  OPEN_SCIENCE_PREFLIGHT_ALERT_DELIVERY: "scripts/ops/host-preflight.mjs",
  OPEN_SCIENCE_PREFLIGHT_MIN_FREE_BYTES: "scripts/ops/host-preflight.mjs",
  OPEN_SCIENCE_PREFLIGHT_MONITORING: "scripts/ops/host-preflight.mjs",
  OPEN_SCIENCE_PREFLIGHT_OBJECT_STORAGE: "scripts/ops/host-preflight.mjs",
  OPEN_SCIENCE_PRODUCTION_STATE_SECRETS_DIR: "scripts/ops/configure-production-state.mjs",
  // The engine volume's capture runs on the host with Docker authority no container holds; only its receipt's
  // directory and age reach the web container, through the backup overlay.
  OPEN_SCIENCE_OPENVIKING_BACKUP_ENABLED: "scripts/ops/openviking-backup.mjs",
  OPEN_SCIENCE_OPENVIKING_BACKUP_DIR: "scripts/ops/openviking-backup.mjs",
  OPEN_SCIENCE_OPENVIKING_BACKUP_MAX_SETS: "scripts/ops/openviking-backup.mjs",
  OPEN_SCIENCE_OPENVIKING_BACKUP_MAX_PAUSE_SECONDS: "scripts/ops/openviking-backup.mjs",
  OPEN_SCIENCE_OPENVIKING_DATA_VOLUME: "scripts/ops/openviking-backup.mjs",
  OPEN_SCIENCE_OPENVIKING_CONTAINER: "scripts/ops/openviking-backup.mjs",
  // Read on the host before anything starts: it is written into
  // monitoring/targets/tls.json, which Prometheus then discovers by file. The
  // value never enters a container, so passing it through compose would be the
  // pretence this test exists to refuse.
  OPEN_SCIENCE_PUBLIC_HEALTH_URL: "scripts/ops/configure-monitoring.mjs",
};

/** The levers whose whole purpose is to be set at deploy time, and the services
 *  that have to receive them.
 *
 *  `OPEN_SCIENCE_RUNTIME_KERNEL` used to head this list. It was the kernel
 *  rollback lever, and it is gone with the kernel it rolled back to — the
 *  variable is refused by name now, so a deployment that still set it would be
 *  told so at startup rather than ignored. What stays is the property it was
 *  written to prove: a documented lever that no service receives is a knob that
 *  does nothing and says nothing. */
const operatorLevers = {
  OPEN_SCIENCE_METHOD_CONCISE_DISTILLATION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_CAMP_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_PASTED_INSTRUCTION_ROBUST_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_FORGET_REQUEST_CHECK_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_FORGET_TOOL_HINT_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_MEMORY_PERSON_MERGE_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_MEMORY_FORGET_TARGETS_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_METHOD_CONSOLIDATION_QUEUE_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_METHOD_CONSOLIDATION_RECALL_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_METHOD_CONSOLIDATION_MODEL_CALLS: ["open-science-web"],
  OPEN_SCIENCE_METHOD_PENDING_RETIREMENT_MOUNT_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_AGENT_RUN_LEDGER_ROTATION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_RUNTIME_UI_PROXY_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  // Both launch paths must install the optional MCP; its private token stays on web.
  OPEN_SCIENCE_TOOLUNIVERSE_MCP_URL: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_TOOLUNIVERSE_GATEWAY_INTERNAL_URL: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_SAAS_PROFILE_UNCONFIGURED: ["open-science-web"],
  // The way back to server-side repair rounds, off by default since
  // 2026-09-17. A lever that does not arrive leaves an operator believing the
  // gate sends packages back when it attaches its findings instead.
  OPEN_SCIENCE_GATE_REPAIR_ROUNDS: ["open-science-web"],
  // Declared `true` in .env.example and read by config.mjs, and for a while
  // passed by neither compose service: an operator turning the LLM fallback
  // classifier off got the shipped default and no indication their setting had
  // been dropped on the floor.
  OPEN_SCIENCE_LLM_ROUTING_ENABLED: ["open-science-web"],
  // The learning loop defaults on since 2026-09-08, which is what makes the
  // off switch load-bearing: a deployment that decides not to spend on
  // distillation edits `.env`, and if the variable never reaches the service
  // the loop keeps running and nothing says so. The window and the concurrency
  // are the other two knobs that bound what "on" costs.
  OPEN_SCIENCE_LEARNING_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_WINDOW: ["open-science-web"],
  // The zone the window is written in. Read by config.mjs since 2026-09-15 and
  // passed by no compose file until 2026-09-20, so the window ran on UTC.
  OPEN_SCIENCE_LEARNING_WINDOW_TIMEZONE: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_CONCURRENCY: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_RUN_LIMIT_CNY: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_DAILY_LIMIT_CNY: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_WEEKLY_LIMIT_CNY: ["open-science-web"],
  // The unused-method stop (2026-10-12). Unset, the code's 20 holds.
  OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS: ["open-science-web"],
  // The thinking budget was a literal `high` in the gateway until 2026-09-09,
  // so the lever is new and this is what makes it real.
  OPEN_SCIENCE_DEEPSEEK_REASONING_EFFORT: ["open-science-web"],
  // Selecting a recall index is a deployment decision, and the failure mode of
  // a missing lever here is the quiet one: the deployment keeps whichever
  // provider the compose default names — `openviking` since 2026-09-11, so an
  // operator who chose `builtin` keeps paying for embeddings — and every recall
  // still returns memories, which is why nothing ever reports the setting was
  // dropped.
  OPEN_SCIENCE_MEMORY_PEOPLE_ACROSS_PROJECTS_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_FILE_SEARCH_MIN_SCORE: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_INDEX_PROVIDER: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_INDEX_STRICT: ["open-science-web"],
  OPEN_SCIENCE_OPENVIKING_URL: ["open-science-web"],
  OPEN_SCIENCE_OPENVIKING_ACCOUNT: ["open-science-web"],
  // OpenViking as an engine (2026-10-13). The budget is the platform's own money for the engine's model calls, and a
  // request it refuses is lost for good: a value that did not arrive would leave the default deciding that. The two
  // switches are how a deployment keeps native memory or knowledge compile off while the index stays on; undelivered,
  // each follows the index and the operator believes otherwise.
  OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY: ["open-science-web"],
  OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS: ["open-science-web"],
  OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED: ["open-science-web"],
  // Read by config.mjs and passed by no compose file until 2026-09-16: turning
  // memory off, opening the agent memory API, or excluding an evaluation's
  // projects from extraction all did nothing from .env. The last one reached
  // production only through a private override's environment map.
  OPEN_SCIENCE_MEMORY_ENABLED: ["open-science-web"],
  // The controller builds the same runtime launch environment as the API; both must receive the default-off wording switch.
  OPEN_SCIENCE_MEMORY_STANDING_INSTRUCTIONS_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_AGENT_MEMORY_API_ENABLED: ["open-science-web"],
  // The standing profile a conversation is handed up front and the recall tool's answer size (review M6, 2026-10-10): limits on what
  // reaches the model, which an operator tunes and which must not fall back to the default unseen.
  OPEN_SCIENCE_MEMORY_PROFILE_MAX_RECORDS: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_RECALL_TOOL_LIMIT: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_RECALL_TOOL_MAX_LIMIT: ["open-science-web"],
  // The memory gateway's limits and the native memory worker's cadence (2026-10-13): each bounds what a runtime's memory
  // plugin can spend of the engine and of the platform's extraction budget, and one that did not arrive leaves the default
  // deciding it while the operator believes otherwise.
  OPEN_SCIENCE_MEMORY_GATEWAY_RATE_PER_MINUTE: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_GATEWAY_COMMITS_PER_HOUR: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_GATEWAY_MAX_BODY_BYTES: ["open-science-web"],
  OPEN_SCIENCE_MEMORY_GATEWAY_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_SCAN_MS: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_REPLAY_ATTEMPTS: ["open-science-web"],
  // The weekly consolidation of a native account's memories (2026-10-23): off until probed; an interval an operator tunes.
  OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_INTERVAL_DAYS: ["open-science-web"],
  // The judge of a reworded repeat of a removed line (2026-10-23): a model call a commit at most, bounded per account per day.
  OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_DAILY_CALLS: ["open-science-web"],
  // The page's import of what another assistant remembered (2026-10-25): the offers an account may ask for in an hour.
  OPEN_SCIENCE_MEMORY_IMPORT_OFFERS_PER_HOUR: ["open-science-web"],
  // The turn committer (2026-10-14): when the control plane commits a conversation to the engine, and how many commits and waiting
  // conversations it holds. Each commit that finds something pending is one extraction call on the platform's budget.
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_SETTLE_MS: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ATTEMPTS: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY: ["open-science-web"],
  OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_MAX_SCHEDULED: ["open-science-web"],
  // The two delegation limits that replaced `maxParallelChildren` (2026-09-18).
  // The controller builds the hosted launch plan and so is the service that
  // actually writes them into a runtime container; the web API builds it when
  // it launches directly. The old variable reached neither.
  OPEN_SCIENCE_MAX_CHILDREN_TOTAL: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_MAX_CONCURRENT_CHILDREN: ["open-science-web", "open-science-runtime-controller"],
  // Read by harness-port's compactionConfigFromEnv in both services and passed
  // by no compose file until 2026-09-18: the threshold lever the review's
  // cheapest experiment (0.8 -> 0.5) needs did nothing from .env, and the
  // controller, which writes it into every runtime, never saw it. The gateway
  // body limit reaches the controller because the request-size guard is a
  // share of it.
  OPEN_SCIENCE_RUNTIME_COMPACTION_THRESHOLD_RATIO: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_RUNTIME_COMPACTION_RETAIN_RATIO: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_RUNTIME_COMPACTION_MAX_TOKENS: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_RUNTIME_COMPACTION_MAX_REQUEST_BYTES: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_MODEL_GATEWAY_MAX_BODY_BYTES: ["open-science-web", "open-science-runtime-controller"],
  // The socket plugins' off switches (2026-09-27): the controller writes them
  // into every runtime, so a list that reached only the web API would measure
  // a plugin "off" that every runtime still ran.
  OPEN_SCIENCE_RUNTIME_DISABLED_SOCKET_PLUGINS: ["open-science-web", "open-science-runtime-controller"],
  // How long an idle runtime stays warm and when it gives way (2026-09-22):
  // the web API's runtime manager keeps and reaps them.
  OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_RUNTIME_IDLE_YIELD_AFTER_MS: ["open-science-web"],
  // How long a run's dispatch waits for a free runtime slot (2026-10-05).
  OPEN_SCIENCE_RUNTIME_START_WAIT_MS: ["open-science-web"],
  // The retry of a container removal that was not confirmed (2026-10-07): the web API's runtime manager holds and retries it.
  OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MS: ["open-science-web"],
  OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MAX_MS: ["open-science-web"],
  // The frame layer's per-body off switches: the control every body is
  // measured against has to be reachable from .env.
  OPEN_SCIENCE_RUNTIME_UI_FRAME_OFF: ["open-science-web"],
  // The memory evaluation's control arm is this switch; an ablation whose
  // "off" arm silently recalled would measure nothing (2026-09-18).
  OPEN_SCIENCE_MEMORY_RECALL_ENABLED: ["open-science-web"],
  // The IM module and its reservations (2026-09-20). The module switch is how a
  // deployment turns Feishu on; each channel switch and device sign-in is a
  // lever that must be able to stay off, and a lever that never arrives cannot.
  OPEN_SCIENCE_IM_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_IM_PROGRESS_INTERVAL_MS: ["open-science-web"],
  OPEN_SCIENCE_IM_CONVERSATION_IDLE_MINUTES: ["open-science-web"],
  // sec2 (2026-09-20): the per-chat inbound limit is a lever a deployment tunes.
  OPEN_SCIENCE_IM_INBOUND_PER_MINUTE: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_WECHAT_SERVICE_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_WECHAT_CLAWBOT_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_EMAIL_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_APP_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_DINGTALK_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CHANNEL_WECOM_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_APP_API_ENABLED: ["open-science-web"],
  // Knowledge-base search's off switch, which also stops indexing and
  // embedding spend; one that never arrived would keep paying (2026-09-20).
  OPEN_SCIENCE_KB_SEARCH_ENABLED: ["open-science-web"],
  // mem stream (2026-09-20): with no confirmation step, how long an unrepeated
  // inference stays in force is the lever that bounds what automatic memory
  // keeps.
  // rt (2026-09-20): the sign-in warm start's off switch. It starts a runtime
  // per sign-in, which is exactly why a deployment must be able to stop it.
  OPEN_SCIENCE_RUNTIME_WARM_ON_SIGN_IN: ["open-science-web"],
  // rt (2026-09-20): the runtime provider switch and what an AgentBay
  // deployment cannot run without. A provider that does not arrive leaves the
  // deployment on Docker while the operator believes it moved.
  OPEN_SCIENCE_RUNTIME_PROVIDER: ["open-science-web"],
  OPEN_SCIENCE_AGENTBAY_IMAGE_ID: ["open-science-web"],
  OPEN_SCIENCE_AGENTBAY_SANDBOX_ENFORCEMENT: ["open-science-web"],
  OPEN_SCIENCE_AGENTBAY_BRIDGE_SECRET_MODE: ["open-science-web"],
  OPEN_SCIENCE_RUNTIME_GATEWAY_PUBLIC_URL: ["open-science-web"],
  // rt (2026-09-20): the two community client bundles' off switches. A switch
  // that does not arrive leaves a broken bundle in every runtime.
  OPEN_SCIENCE_RUNTIME_ANNOTATION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_RUNTIME_MERMAID_ENABLED: ["open-science-web"],
  // 「前沿动态」 and the knowledge-source plugin (2026-09-22). The module
  // switch, its audience and preview list are how the one-week dry run is run
  // and ended; the budget, the model and the cadences bound what "on" costs;
  // the plugin's address, token file and contract floor are what makes it read
  // anything. A lever that does not arrive leaves the feed on, or off, or
  // paying, with the operator believing otherwise.
  // 「循证 GEO」's research queue (2026-10-10, D-06): each queued task is a billed specialist run, so the ceiling on how many a
  // project holds open is a spend limit, and one that never arrived would leave the default in force while the operator
  // believes theirs applies.
  OPEN_SCIENCE_GEO_RESEARCH_MAX_OPEN: ["open-science-web"],
  // 「循证 GEO」's value profiles (2026-10-10, G10c): how many versions of a profile a project keeps besides its milestones, and how many
  // the upkeep deletes a tick. A lever that never arrived leaves the default in force while the operator believes theirs applies.
  OPEN_SCIENCE_GEO_VALUE_KEEP_VERSIONS: ["open-science-web"],
  OPEN_SCIENCE_GEO_VALUE_PRUNE_PER_TICK: ["open-science-web"],
  // …and how many projects a tick asks the source-change record and the frontier feed about (G10e): the watch's work per tick.
  OPEN_SCIENCE_GEO_SOURCE_WATCH_PROJECTS_PER_TICK: ["open-science-web"],
  // The probe gateway's window (2026-10-10, Q-8): a limit that never arrived would leave the default in force while the operator
  // believes theirs applies, on a channel that drives the platform's logged-in vendor accounts.
  OPEN_SCIENCE_GEO_PROBE_CALLS_PER_MINUTE: ["open-science-web"],
  // The probe tasks' two limits (2026-10-28): the age after which the queue gives up on a task the host accepted, and how long the gateway keeps
  // the record of one it accepted for a runtime. A limit that never arrived leaves the default in force while the operator believes theirs applies.
  OPEN_SCIENCE_GEO_PROBE_TASK_MAX_AGE_MINUTES: ["open-science-web"],
  OPEN_SCIENCE_GEO_PROBE_RESULT_KEEP_HOURS: ["open-science-web"],
  // The inclusion check's age limit (2026-10-10, Q-7): a job held past it is failed so its round can close; a limit that never
  // arrived would hold the round for ever, whatever the operator set.
  OPEN_SCIENCE_GEO_INCLUSION_MAX_HOLD_HOURS: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_AUDIENCE: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_PREVIEW_USERS: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_POLL_MS: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_LEASE_MS: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_MODEL: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_DAILY_TIME: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_TIMEZONE: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_DAILY_BUDGET_CNY: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_PROCESS_CONCURRENCY: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_OFFPEAK: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_SELECT_THRESHOLD: ["open-science-web"],
  // The preprint lane (2026-10-10, F12b): how many preprints and company news a day are selected without reaching the line, and the
  // total they must reach. A limit that never arrived would leave the default in force while the operator believes theirs applies.
  OPEN_SCIENCE_FRONTIER_PREPRINT_LANE_PER_DAY: ["open-science-web"],
  OPEN_SCIENCE_FRONTIER_PREPRINT_LANE_MIN_SCORE: ["open-science-web"],
  // The safety push ceiling (2026-10-10, F12c): a Class I recall and a boxed-warning alert reach every reader with the push on, and this is
  // what keeps a day of them from being a stream. A limit that never arrived would leave 3 in force while the operator believes theirs applies.
  OPEN_SCIENCE_FRONTIER_SAFETY_PUSH_DAILY_CAP: ["open-science-web"],
  // The events route's per-reader limit (ct-track 2026-10-24): one that never arrived would leave 300 in force while the operator
  // believes theirs applies.
  OPEN_SCIENCE_FRONTIER_EVENTS_PER_MINUTE: ["open-science-web"],
  // The prediction registry and the evidence zones' public pages (evidence-flywheel F25, B7, 2026-10-05): a lever that does not arrive leaves
  // the registry off, or the public pages indexable, with the operator believing otherwise.
  OPEN_SCIENCE_PREDICTION_REGISTRY_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_PUBLIC_WEB_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_PUBLIC_INDEXABLE: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_PUBLIC_RATE_PER_MINUTE: ["open-science-web"],
  // The card-citation gift (F07): off and worth 0 until the owner chooses an amount.
  OPEN_SCIENCE_EVIDENCE_CITATION_GIFT_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_CITATION_GIFT_AMOUNT: ["open-science-web"],
  // Keeping the cards current and answering readers' challenges (flywheel F13/F14, 2026-10-05): the switch and the four limits a deployment tunes.
  OPEN_SCIENCE_EVIDENCE_UPKEEP_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_UPKEEP_BATCH: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_UPKEEP_INTERVAL_HOURS: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_CHALLENGES_PER_DAY: ["open-science-web"],
  // The flywheel's own figures (2026-10-06): a switch that does not arrive leaves the operator route answering 404 while the operator believes it is on.
  OPEN_SCIENCE_EVIDENCE_FLYWHEEL_METRICS_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_BATCH: ["open-science-web"],
  // The floor of different operator accounts a lead needs before it reads as ready for the offline lab (2026-10-10, D-E12): validated by
  // both the API and the controller, so both must receive it, or one would switch the module off over a value the other never saw.
  OPEN_SCIENCE_EVOLUTION_OPERATOR_SIGNAL_FLOOR: ["open-science-web", "open-science-runtime-controller"],
  // The promotion of a person's general method to the pack of everyone's (2026-10-25): a lever that never arrived would leave the default on, and three a day, whatever the operator set.
  OPEN_SCIENCE_OFFICIAL_PROMOTION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_OFFICIAL_PROMOTION_PER_DAY: ["open-science-web"],
  // An account is a voice only in standing (2026-10-27): a floor that never arrived would hold at fourteen days and three runs whatever the operator set.
  OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_ACCOUNT_AGE_DAYS: ["open-science-web"],
  OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_FINISHED_RUNS: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_VERIFY_READS_PER_DAY: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_CHALLENGE_DAILY_BUDGET_CNY: ["open-science-web"],
  // Sharing memory inside the platform (evidence-flywheel F17-F19, 2026-10-05): a lever that does not arrive leaves share links
  // living and used by the defaults while the operator believes they shortened them, or a new author's pack counted as
  // corroborated by a threshold the operator never set, or by accounts of any age and use.
  OPEN_SCIENCE_CAPSULE_SHARE_ENABLED: ["open-science-web"],
  // The platform's official starter packs: a lever that does not arrive publishes and mounts them whatever the operator set.
  OPEN_SCIENCE_OFFICIAL_PACKS_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_LINK_TTL_DAYS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_LINK_MAX_USES: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNTS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_KEPT_DAYS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNT_AGE_DAYS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_FINISHED_RUNS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_SHARE_DELIVERIES_PER_DAY: ["open-science-web"],
  // What bounds the capsule store (review C4e): a limit that does not arrive leaves the derivation gate and the snapshot cap at their
  // shipped numbers while the operator believes they raised or lowered them.
  OPEN_SCIENCE_CAPSULE_KDF_CONCURRENCY: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_KDF_MAX_WAITING: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_KDF_MAX_WAIT_MS: ["open-science-web"],
  OPEN_SCIENCE_CAPSULE_MAX_LIVE_SNAPSHOTS: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_PER_PROJECT: ["open-science-web"],
  OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_ITEMS: ["open-science-web"],
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_URL: ["open-science-web"],
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_TOKEN_FILE: ["open-science-web"],
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_POLL_MS: ["open-science-web"],
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_MIN_CONTRACT: ["open-science-web"],
  // The independent reviewer (2026-09-23): the module switch, the model and
  // endpoint it calls, and the bounds on what one review may cost and take. A
  // lever that does not arrive leaves the reviewer off while the operator
  // believes it is on — or on, and paying, while they believe it is off.
  // The controller writes EVIMED_REVIEW_ENABLED into every runtime it
  // launches; without the switch there, no submission ever asked (2026-09-23).
  OPEN_SCIENCE_REVIEW_ENABLED: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_REVIEW_MODEL: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_API_BASE: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_EDITOR_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_THINKING_BUDGET: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_MAX_OUTPUT_TOKENS: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_EDITOR_PASSES: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_REPLIES_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_REPLY_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_REPLY_CONCURRENCY: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_POLL_MS: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_REFERENCE_TIMEOUT_MS: ["open-science-web"],
  // TypeSafe's Jev, the reply check's first pass (2026-09-24): on wherever its
  // key is mounted, so the off switch is what keeps a key in place and stops
  // paying; the timeout decides when the reviewer takes every sentence. The
  // web API is the only caller — no runtime ever talks to Jev.
  OPEN_SCIENCE_REVIEW_JEV_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS: ["open-science-web"],
  // The register judge's per-run line cap (J4): without it a run's whole report is one Jev request per line.
  OPEN_SCIENCE_JEV_REGISTER_MAX_LINES: ["open-science-web"],
  // The one switch for every Jev site (2026-10-10): with it off the key stays mounted and each site takes the path it had before
  // Jev. A lever that does not arrive leaves every site judging while the operator believes none is.
  OPEN_SCIENCE_JEV_ENABLED: ["open-science-web"],
  // The decision model's provider (2026-12-01: Bailian by default, TypeSafe by hand) and Bailian's endpoint: a provider switched in .env
  // that never arrives leaves every site on the other one.
  OPEN_SCIENCE_DECISION_PROVIDER: ["open-science-web"],
  OPEN_SCIENCE_DECISION_API_BASE: ["open-science-web"],
  // The `evimed` login mode (fusion plan 2026-09-26 §9.2): the switch is how a
  // deployment lets the EviMed shell sign its researchers in, and the
  // introspection URL is the one setting the mode cannot default. A lever that
  // never arrives leaves the mode off while the operator believes it is on —
  // and, worse, leaves `OPEN_SCIENCE_AUTH_MODE=evimed` with nowhere to ask.
  OPEN_SCIENCE_EVIMED_AUTH_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_EVIMED_USER_INTROSPECT_URL: ["open-science-web"],
  OPEN_SCIENCE_EVIMED_INTROSPECT_TIMEOUT_MS: ["open-science-web"],
  OPEN_SCIENCE_EVIMED_INTROSPECT_CACHE_TTL_MS: ["open-science-web"],
  // 「转为深度研究」 (fusion plan §9.5): read by config.mjs since 2026-09-26 and
  // passed by no compose file until 2026-09-28, so the handoff answered
  // "off" in every deployment however .env was set.
  OPEN_SCIENCE_RESEARCH_HANDOFF_ENABLED: ["open-science-web"],
  // The specialist engines' model calls through the gateway (gap E4,
  // 2026-09-29). The adapters receive it as EVIMED_ENGINE_MODEL_GATEWAY; the
  // web API must receive it too, or it refuses every credential the adapters
  // ask for and every job is turned away.
  OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED: ["open-science-web"],
  OPEN_SCIENCE_ENGINE_MODEL_TOKEN_TTL_SECONDS: ["open-science-web"],
  // 「虚拟临床研究」 intake conversions (2026-10-04): the controller builds the
  // disposable container (memory, deadline, slots) and the API decides what its
  // answer means (pages, characters per page, bytes), so every limit reaches
  // both. A limit that reached only one would be a ceiling the other side
  // enforces at a different number: a controller killing at 60 s while the API
  // waits for 30, or an API that refuses at 25 MB a file the controller would
  // not have started.
  OPEN_SCIENCE_VCR_INTAKE_MAX_BYTES: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_INTAKE_MAX_PAGES: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_INTAKE_MIN_CHARS_PER_PAGE: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_INTAKE_TIMEOUT_MS: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_INTAKE_MEMORY: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_INTAKE_CONCURRENCY: ["open-science-web", "open-science-runtime-controller"],
  OPEN_SCIENCE_VCR_DIGITIZE_MAX_PIXELS: ["open-science-web", "open-science-runtime-controller"],
  // How long a vcr_simulate call waits for its own job (2026-10-08): the plan that
  // writes it into a runtime is built by the controller as well as the web API, and
  // a lever that reached only one would be a wait the other never applied.
  OPEN_SCIENCE_VCR_STATUS_WAIT_SECONDS: ["open-science-web", "open-science-runtime-controller"],
  // The deployment's agreements with its model providers (2026-10-10): on by default, which is what makes the off switch load-bearing,
  // and the reference is what each cloud read's audit row names as its basis. A lever that never arrived would leave every
  // study document readable by the providers, or none, whatever the operator set.
  OPEN_SCIENCE_VCR_PROVIDER_AGREEMENTS: ["open-science-web"],
  OPEN_SCIENCE_VCR_PROVIDER_AGREEMENT_REFERENCE: ["open-science-web"],
  // The largest table the API takes from an upload is the largest one an import
  // may produce: the controller hands it to the converter as its table ceiling.
  OPEN_SCIENCE_VCR_DATA_MAX_BYTES: ["open-science-web", "open-science-runtime-controller"],
  // The data plane's HOST path reaches the controller alone: it binds a record's
  // staged file and output directory out of the plane's scratch area by this path
  // (the Docker socket resolves a bind source on the host). Without it every PDF
  // or Word record answers that this deployment cannot convert it.
  OPEN_SCIENCE_VCR_DATA_PLANE_HOST_DIR: ["open-science-runtime-controller"],
  // The research-database connector's egress allowlist (2026-10-28): the connector exists only when this and the keyring file are
  // both set, so a value that never arrived would leave it off whatever the operator wrote.
  OPEN_SCIENCE_RESEARCH_DB_ALLOW: ["open-science-web"],
};

async function composeFiles() {
  const names = (await readdir(deployDir)).filter((name) => name.endsWith(".yml")).sort();
  assert.ok(names.length >= 5, `found ${names.length} compose files; the scan is wrong, not the directory`);
  return Promise.all(names.map(async (name) => ({ name, text: await readFile(path.join(deployDir, name), "utf8") })));
}

test("every documented deployment variable is named where something can act on it", async () => {
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  // Commented keys count: a commented example is still an instruction, and it
  // is the form the rollback lever takes.
  const documented = [...example.matchAll(/^#? *(OPEN_SCIENCE_[A-Z0-9_]+)=/gm)].map((match) => match[1]);
  assert.ok(documented.length >= 100, `parsed ${documented.length} keys from .env.example; the parse is wrong`);

  const files = await composeFiles();
  const named = new Set(files.flatMap(({ text }) => [...text.matchAll(/OPEN_SCIENCE_[A-Z0-9_]+/g)].map((m) => m[0])));
  assert.ok(named.size >= 100, `parsed ${named.size} names from the compose files; the parse is wrong`);

  const unreachable = [...new Set(documented)].filter((key) => !named.has(key)).sort();
  const unexplained = unreachable.filter((key) => !Object.hasOwn(hostSideOnly, key));
  assert.deepEqual(
    unexplained,
    [],
    `.env.example documents ${unexplained.join(", ")}, and no compose file passes ${unexplained.length === 1 ? "it" : "them"} anywhere`,
  );

  // An exemption that has become false, or was never true, protects nothing.
  for (const [key, script] of Object.entries(hostSideOnly)) {
    assert.ok(unreachable.includes(key), `${key} no longer needs a host-side exemption; drop it from the list`);
    const source = await readFile(path.join(repoRoot, script), "utf8");
    assert.ok(source.includes(key), `${key} is exempted as host-side for ${script}, which never names it`);
  }
});

test("the operator levers reach the services that read them", async () => {
  const files = await composeFiles();
  for (const [key, services] of Object.entries(operatorLevers)) {
    for (const service of services) {
      const carriers = files.filter(({ text }) => {
        // `merge`: a lever may arrive through a shared anchor (`<<: [*runtime-caps, *vcr-intake]`),
        // which is how the controller and the API are made to read one definition.
        const environment = YAML.parse(text, { merge: true })?.services?.[service]?.environment;
        return environment != null && Object.hasOwn(environment, key);
      });
      assert.ok(
        carriers.length > 0,
        `no compose file passes ${key} to ${service}, so setting it in .env changes nothing there`,
      );
    }
  }
});

/** Variables config.mjs reads that the web container is deliberately never
 *  handed, and why. Two kinds need no row, because the test derives them: a
 *  name loadConfig refuses (a retired variable must fail where it is set, not
 *  travel), and a secret's value form whose `_FILE` form the web API receives
 *  (a secret travels as a mounted file). */
const notForTheContainer = {
  OPEN_SCIENCE_RELEASE_GATE_MODEL_GATEWAY_INTERNAL_URL: "operator-only receipt/controller endpoint; ordinary web runtimes use the normal model gateway",
  // A checkout's development shortcuts: the sibling 项目代码/ engines run in
  // place, and .evimed-local/ supplies the rest. A hosted deployment reaches
  // each engine through its adapter's URL (EVIMED_*_URL), which is passed.
  OPEN_SCIENCE_LOCAL_AUTO_CONFIG: "development",
  OPEN_SCIENCE_META_AGENT_ROOT: "development",
  OPEN_SCIENCE_META_AGENT_PYTHON: "development",
  OPEN_SCIENCE_MR_AGENT_ROOT: "development",
  OPEN_SCIENCE_MR_AGENT_PYTHON: "development",
  OPEN_SCIENCE_BIBLIOMETRIC_AGENT_ROOT: "development",
  OPEN_SCIENCE_BIBLIOMETRIC_AGENT_PYTHON: "development",
  OPEN_SCIENCE_RESEARCH_TOPIC_AGENT_ROOT: "development",
  OPEN_SCIENCE_RESEARCH_TOPIC_AGENT_PYTHON: "development",
  OPEN_SCIENCE_PEER_REVIEW_AGENT_ROOT: "development",
  OPEN_SCIENCE_PEER_REVIEW_AGENT_PYTHON: "development",
  OPEN_SCIENCE_DRUG_SAFETY_AGENT_ROOT: "development",
  OPEN_SCIENCE_DRUG_SAFETY_AGENT_PYTHON: "development",
  OPEN_SCIENCE_PHARMACY_REFERENCE_DB: "development",
  OPEN_SCIENCE_TERMINOLOGY_DB: "development",
  // The desktop-era file stores, under OPEN_SCIENCE_DATA_DIR (which the image
  // sets); a hosted deployment keeps users and sessions in PostgreSQL.
  OPEN_SCIENCE_USERS_FILE: "development",
  OPEN_SCIENCE_SESSIONS_FILE: "development",
  // The image's own layout: the defaults are the directories it was built with.
  OPEN_SCIENCE_AGENT_PACKAGE_DIRS: "image",
  OPEN_SCIENCE_CAPABILITY_DIRS: "image",
  OPEN_SCIENCE_DSH_BIN: "image",
  // The pins come from the release manifest and deps-version.json; an
  // environment override would name a kernel the image does not contain.
  // (OPEN_SCIENCE_DSH_VERSION is the runtime image's build argument.)
  OPEN_SCIENCE_DSH_VERSION: "pin",
  OPEN_SCIENCE_SOCKET_BUNDLE_VERSION: "pin",
  // The name the two delegation limits replaced on 2026-09-18, read only as
  // their fallback; the two that replaced it are passed.
  OPEN_SCIENCE_MAX_PARALLEL_CHILDREN: "alias",
  // `full` fails hosted readiness (full_approval_enabled), so the only value a
  // hosted container can run with is the code's own.
  OPEN_SCIENCE_APPROVAL_MODE: "hosted policy",
  // The backup container's secret. The web API learns that backups are
  // encrypted from OPEN_SCIENCE_BACKUP_ENCRYPTION_ACK and never holds the key.
  OPEN_SCIENCE_BACKUP_PASSPHRASE: "backup container",
  OPEN_SCIENCE_BACKUP_PASSPHRASE_FILE: "backup container",
  // The data plane as the Docker daemon sees it, read by the runtime controller
  // to bind a record's staged file out of the plane. The web API reaches the
  // plane at /data-plane (OPEN_SCIENCE_VCR_DATA_PLANE_DIR, which it does receive)
  // and has no use for the host path.
  OPEN_SCIENCE_VCR_DATA_PLANE_HOST_DIR: "the controller's",
};

test("every variable config.mjs reads reaches the web API, or says why it does not", async () => {
  // The per-lever list above is written by hand, one incident at a time, and
  // it missed OPEN_SCIENCE_RESEARCH_HANDOFF_ENABLED (2026-09-26): the switch
  // for 「转为深度研究」 was read by config.mjs and passed by no compose file,
  // so the feature could not be turned on in any deployment. The class, not
  // the instance: every name config.mjs reads is a lever someone will set.
  const configSource = await readFile(path.join(repoRoot, "apps/server/src/config.mjs"), "utf8");
  // And the settings modules config.mjs delegates to. The research billing
  // keys are read in researchBillingConfig.mjs (2026-10-03), so a scan of
  // config.mjs alone could not see a compose file drop any of the seven.
  const settingsModules = [...configSource.matchAll(/^import .* from "\.\/([A-Za-z0-9]+Config\.mjs)";?$/gm)].map((match) => match[1]);
  assert.ok(settingsModules.includes("researchBillingConfig.mjs"), `found ${settingsModules.length} settings modules imported by config.mjs; the derivation did not walk`);
  const sources = [configSource, ...await Promise.all(settingsModules.map((name) => readFile(path.join(repoRoot, "apps/server/src", name), "utf8")))];
  const code = sources.join("\n").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const read = new Set(code.match(/OPEN_SCIENCE_[A-Z0-9_]+/g) ?? []);
  assert.ok(read.size >= 300 && read.has("OPEN_SCIENCE_RESEARCH_HANDOFF_ENABLED") && read.has("OPEN_SCIENCE_DEEPSEEK_API_KEY")
    && read.has("OPEN_SCIENCE_RESEARCH_BILLING_ENABLED"),
    `read ${read.size} names from config.mjs and its settings modules; the scan did not walk`);

  const files = await composeFiles();
  const dockerfile = await readFile(path.join(deployDir, "Dockerfile"), "utf8");
  const received = new Set([
    ...files.flatMap(({ text }) => Object.keys(YAML.parse(text, { merge: true })?.services?.["open-science-web"]?.environment ?? {})),
    ...[...dockerfile.matchAll(/^ENV (OPEN_SCIENCE_[A-Z0-9_]+)=/gm)].map((match) => match[1]),
  ]);
  assert.ok(received.size >= 300 && received.has("OPEN_SCIENCE_DATA_DIR"), `the web API receives ${received.size} names; the compose files were not read`);

  /** @param {string} name */
  const refused = (name) => {
    const saved = process.env[name];
    process.env[name] = "x";
    try {
      loadConfig({ rootDir: repoRoot });
      return false;
    } catch (error) {
      return /is not read any more/.test(String(/** @type {Error} */ (error)?.message));
    } finally {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    }
  };
  const missing = [...read].filter((name) => !received.has(name)).sort();
  const retired = missing.filter(refused);
  const secretValues = missing.filter((name) => received.has(`${name}_FILE`));
  assert.ok(retired.includes("OPEN_SCIENCE_RUNTIME_KERNEL") && secretValues.includes("OPEN_SCIENCE_DEEPSEEK_API_KEY"),
    `derived ${retired.length} retired names and ${secretValues.length} secret value forms; the derivation is broken`);

  const unexplained = missing.filter((name) => !retired.includes(name) && !secretValues.includes(name) && !Object.hasOwn(notForTheContainer, name));
  assert.deepEqual(unexplained, [],
    `config.mjs reads ${unexplained.join(", ")}, and no compose file passes ${unexplained.length === 1 ? "it" : "them"} to open-science-web: pass it (the value-less \`KEY:\` form) and document it in .env.example, or give it a row in notForTheContainer`);
  for (const name of Object.keys(notForTheContainer)) {
    assert.ok(read.has(name), `${name} is exempted, and config.mjs no longer reads it; drop the row`);
    assert.ok(missing.includes(name) && !retired.includes(name) && !secretValues.includes(name),
      `${name} no longer needs an exemption; drop the row`);
  }
});

test("every Jev setting config.mjs reads is documented in .env.example and reaches the web API", async () => {
  // The three keys of the shared judge sites (the sites' off list, the online wait, the background concurrency) were
  // read by config.mjs and passed by compose from the day they shipped, and documented nowhere an operator looks.
  const configSource = await readFile(path.join(repoRoot, "apps/server/src/config.mjs"), "utf8");
  const code = configSource.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const read = [...new Set(code.match(/OPEN_SCIENCE_[A-Z0-9_]*JEV[A-Z0-9_]*/g) ?? [])].sort();
  assert.ok(read.length >= 5 && read.includes("OPEN_SCIENCE_JEV_DISABLED_SITES") && read.includes("OPEN_SCIENCE_REVIEW_JEV_ENABLED"),
    `read ${read.length} Jev names from config.mjs; the scan did not walk`);
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  const documented = new Set([...example.matchAll(/^#? *(OPEN_SCIENCE_[A-Z0-9_]+)=/gm)].map((match) => match[1]));
  assert.deepEqual(read.filter((name) => !documented.has(name)), [], "a Jev setting config.mjs reads is not documented in deploy/web/.env.example");
  const files = await composeFiles();
  const received = new Set(files.flatMap(({ text }) => Object.keys(YAML.parse(text, { merge: true })?.services?.["open-science-web"]?.environment ?? {})));
  assert.deepEqual(read.filter((name) => !received.has(name)), [], "a Jev setting config.mjs reads is not passed to open-science-web");
});

test("no compose file pins an operator lever to a literal", async () => {
  // Two overlays once set the same key to two different literals on the same
  // service, and which one won depended on the order of -f flags. The .env
  // value was unreadable from either. A lever must be interpolated or passed
  // through, never written down.
  const files = await composeFiles();
  const levers = Object.keys(operatorLevers);
  for (const { name, text } of files) {
    const document = YAML.parse(text, { merge: true });
    for (const [service, definition] of Object.entries(document?.services ?? {})) {
      for (const [key, value] of Object.entries(definition?.environment ?? {})) {
        if (!levers.includes(key)) continue;
        assert.ok(
          value == null || String(value).includes(`\${${key}`),
          `${name} pins ${key} on ${service} to the literal ${JSON.stringify(value)}; .env can no longer move it`,
        );
      }
    }
  }
});

/** Settings the launch plan reads that the controller does not need, and why.
 *  Each must still be true: read by the plan, received by the web API, absent
 *  from the controller. */
const controllerNeedsNot = {
  // The controller takes the capsule and revision gateway addresses from the
  // web API's request and checks them against its own fixed endpoints
  // (runtimeControllerServer.mjs); the store decides only the default address
  // it never computes.
  OPEN_SCIENCE_STATE_STORE: "the capsule and revision addresses arrive in the request",
  // The port only makes up the web-search gateway address when none is given,
  // and the controller is given one.
  OPEN_SCIENCE_PORT: "the web-search gateway address is passed whole",
  // The API owns token issuance; this privileged process deliberately holds
  // no signing key (runtimeManager.mjs), and the two gateway addresses the key
  // would unlock arrive in the request.
  OPEN_SCIENCE_EVIMED_WORKLOAD_SIGNING_SECRET: "the controller holds no signing key, by design",
};

test("every setting the controller's launch plan reads reaches the controller wherever it reaches the web API", async () => {
  // The controller builds each runtime's launch arguments from its own
  // environment. A setting the web API receives and the controller does not
  // is one the deployment believes it made and no runtime ever sees: until
  // 2026-09-23 every runtime started with EVIMED_REVIEW_ENABLED=0 while
  // readiness and /api/me said the reviewer was on.
  const source = await readFile(path.join(repoRoot, "apps/server/src/runtimeManager.mjs"), "utf8");
  /** @type {Map<string, string>} */
  const bodies = new Map([...source.matchAll(/^(?:export )?(?:async )?function (\w+)\([\s\S]*?^\}\n/gm)].map((match) => [match[1], match[0]]));
  /** @type {Set<string>} */
  const read = new Set();
  const seen = new Set();
  const queue = ["buildRuntimeLaunchPlan"];
  while (queue.length) {
    const name = String(queue.shift());
    if (seen.has(name) || !bodies.has(name)) continue;
    seen.add(name);
    const body = String(bodies.get(name));
    for (const match of body.matchAll(/\bconfig\.(\w+)/g)) read.add(match[1]);
    for (const match of body.matchAll(/\b(\w+)\(config\b/g)) queue.push(match[1]);
  }
  assert.ok(read.has("runtimeReviewEnabled") && read.has("runtimeMemoryLimit") && read.has("webSearchGatewayInternalUrl") && read.size >= 25,
    `the walk read ${read.size} settings from the launch plan; it did not walk`);

  // Which variables move each of those settings, asked of loadConfig itself,
  // so an indirection (reviewConfigured, a fallback name) is followed.
  const configSource = await readFile(path.join(repoRoot, "apps/server/src/config.mjs"), "utf8");
  const names = [...new Set(configSource.match(/OPEN_SCIENCE_[A-Z0-9_]+/g) ?? [])];
  const saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("OPEN_SCIENCE_")));
  /** @type {Map<string, Set<string>>} */
  const moves = new Map();
  try {
    for (const key of Object.keys(saved)) delete process.env[key];
    const base = /** @type {Record<string, unknown>} */ (loadConfig({ rootDir: repoRoot }));
    for (const name of names) {
      // A bounded integer refuses 7 and a time zone refuses a word: "120000" and "UTC" are values those settings take, so a
      // variable that only accepts a real value is still seen to move what it moves (review R2, 2026-12-11).
      for (const value of ["true", "7", "probe-value", "http://probe.invalid/x", "120000", "UTC"]) {
        process.env[name] = value;
        let probed;
        try { probed = /** @type {Record<string, unknown>} */ (loadConfig({ rootDir: repoRoot })); } catch { probed = null; }
        delete process.env[name];
        if (!probed) continue;
        for (const key of read) {
          if (JSON.stringify(probed[key]) !== JSON.stringify(base[key])) moves.set(name, (moves.get(name) ?? new Set()).add(key));
        }
      }
    }
  } finally {
    for (const name of names) delete process.env[name];
    Object.assign(process.env, saved);
  }
  assert.ok(moves.get("OPEN_SCIENCE_REVIEW_ENABLED")?.has("runtimeReviewEnabled"), "loadConfig was not probed; the mapping is empty");

  const files = await composeFiles();
  /** @param {string} service */
  const received = (service) => new Set(files.flatMap(({ text }) => Object.keys(YAML.parse(text, { merge: true })?.services?.[service]?.environment ?? {})));
  const web = received("open-science-web");
  const controller = received("open-science-runtime-controller");
  assert.ok(web.size >= 100 && controller.size >= 20, "the compose files were not read");

  const gaps = [...moves.keys()].filter((name) => web.has(name) && !controller.has(name)).sort();
  const unexplained = gaps.filter((name) => !Object.hasOwn(controllerNeedsNot, name));
  assert.deepEqual(unexplained, [], `the web API receives ${unexplained.join(", ")} and the controller, which launches the runtimes, does not: ${unexplained.map((name) => `${name} → ${[...(moves.get(name) ?? [])].join("/")}`).join("; ")}`);
  for (const name of Object.keys(controllerNeedsNot)) {
    assert.ok(gaps.includes(name), `${name} no longer needs an exemption from the controller's environment; drop it from the list`);
  }
});

test("TypeSafe's key reaches the web API from an optional mount, and nothing else", async () => {
  // The owner approved the key for production on 2026-09-24; a deployment
  // that has not placed it yet must still start. The mount defaults to
  // /dev/null, which config.mjs reads as no key (Jev off, the reviewer judges
  // every sentence) rather than as a broken secret.
  const files = await composeFiles();
  const base = files.find(({ name }) => name === "docker-compose.yml");
  assert.ok(base, "the base compose file was not read");
  const document = YAML.parse(base.text);
  const web = document.services["open-science-web"];
  assert.equal(web.environment.OPEN_SCIENCE_TYPESAFE_API_KEY_FILE, "/run/secrets/typesafe-api-key");
  const mount = web.volumes.find((/** @type {any} */ volume) => volume?.target === "/run/secrets/typesafe-api-key");
  assert.deepEqual(mount, { type: "bind", source: "${OPEN_SCIENCE_TYPESAFE_API_KEY_HOST_FILE:-/dev/null}", target: "/run/secrets/typesafe-api-key", read_only: true });
  // The runtime never holds a provider key; its controller has no use for one.
  for (const { name, text } of files) {
    const services = YAML.parse(text)?.services ?? {};
    for (const [service, definition] of Object.entries(services)) {
      if (service === "open-science-web") continue;
      assert.equal(JSON.stringify(definition ?? {}).includes("TYPESAFE"), false, `${name} hands TypeSafe's key to ${service}`);
    }
  }
  const unset = loadConfig({ rootDir: repoRoot, typesafeApiKeyFile: "/dev/null" });
  assert.equal(unset.typesafeApiKey, "");
  assert.equal(unset.typesafeApiKeyError, null, "/dev/null is no key, not a broken one");
  assert.equal(unset.reviewJevEnabled, false);
});

test("the EviMed evidence key is an optional mount on every service that has it, and /dev/null is no key", async () => {
  // The drug-safety adapter refused to serve without the deployment's key file,
  // so on a deployment without one the web service waited on a container that
  // never became healthy. Owner ruling 2026-10-04: a source nobody configured
  // is the researcher's to configure where they use it. Every mount defaults to
  // /dev/null, which config.mjs reads as no key rather than as a broken secret;
  // a path that cannot be read is still named.
  const files = await composeFiles();
  const base = files.find(({ name }) => name === "docker-compose.yml");
  assert.ok(base, "the base compose file was not read");
  const services = YAML.parse(base.text).services;
  const holders = Object.entries(services)
    .filter(([, definition]) => definition?.volumes?.some((/** @type {any} */ volume) => volume?.target === "/run/secrets/evimed-api-key"))
    .map(([name]) => name).sort();
  assert.deepEqual(holders, ["evimed-drug-evidence-adapter", "evimed-drug-safety-agent", "evimed-meta-agent", "open-science-web"]);
  for (const name of holders) {
    const mount = services[name].volumes.find((/** @type {any} */ volume) => volume?.target === "/run/secrets/evimed-api-key");
    assert.deepEqual(mount, { type: "bind", source: "${OPEN_SCIENCE_EVIMED_API_KEY_HOST_FILE:-/dev/null}", target: "/run/secrets/evimed-api-key", read_only: true }, name);
  }
  const none = loadConfig({ rootDir: repoRoot, evimedApiKeyFile: "/dev/null" });
  assert.equal(none.publicSourceCredentials.evimedEvidence, "");
  assert.equal(none.publicSourceCredentialErrors.evimedEvidence, null, "/dev/null is no key, not a broken one");
  assert.equal(
    loadConfig({ rootDir: repoRoot, evimedApiKeyFile: "/nonexistent/evimed-api-key" }).publicSourceCredentialErrors.evimedEvidence,
    "public_source_evimed_evidence_file_unavailable",
    "a key that is named and cannot be read is still a fault",
  );
});

test("every engine that asks the control plane for a researcher's own key is told where it is", async () => {
  // The adapters ask for the keys their engines read (`_JOB_CONNECTOR_ENV`) at
  // EVIMED_CONNECTOR_CREDENTIAL_URL, and an engine without it only ever has what the
  // deployment holds. Only the MR engine's service named it; the bibliometric,
  // research-topic and drug-safety adapters carried the code and never received the
  // address, and MetaAgent had no code at all.
  const files = await composeFiles();
  const base = files.find(({ name }) => name === "docker-compose.yml");
  assert.ok(base, "the base compose file was not read");
  const services = YAML.parse(base.text).services;
  const adapter = await readFile(path.join(repoRoot, "deploy/specialist-adapter/evimed_specialist_adapter/service.py"), "utf8");
  const table = /_JOB_CONNECTOR_ENV = \{([\s\S]*?)\n\}/.exec(adapter)?.[1] ?? "";
  const kinds = [...table.matchAll(/^\s+"([a-z-]+)": \{[^}]+\},?\s*$/gm)].map((match) => match[1]);
  const serviceOfKind = {
    "mendelian-randomization": "evimed-mr-agent", "bibliometric-analysis": "evimed-bibliometric-agent",
    "research-topic-selection": "evimed-research-topic-agent", "drug-safety-analysis": "evimed-drug-safety-agent",
  };
  assert.deepEqual(kinds.sort(), Object.keys(serviceOfKind).sort(), "an engine kind was added to the adapter's table; name its service here");
  for (const name of [...Object.values(serviceOfKind), "evimed-meta-agent"]) {
    assert.equal(services[name].environment.EVIMED_CONNECTOR_CREDENTIAL_URL,
      "${OPEN_SCIENCE_CONNECTOR_CREDENTIAL_INTERNAL_URL:-http://open-science-web:8787/internal/connectors/v1/credential}", name);
  }
});


test("all six engines use the gateway by default and have a keyless overlay", async () => {
  const base = YAML.parse(await readFile(path.join(deployDir, "docker-compose.yml"), "utf8"));
  const overlay = YAML.parse(await readFile(path.join(deployDir, "docker-compose.engine-keyless.yml"), "utf8"));
  assert.equal(loadConfig({ rootDir: repoRoot }).engineModelGatewayEnabled, true);
  for (const name of ["meta", "mr", "bibliometric", "research-topic", "peer-review", "drug-safety"]) {
    const id = `evimed-${name}-agent`;
    assert.equal(base.services[id].environment.EVIMED_ENGINE_MODEL_GATEWAY, "${OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED:-true}");
    assert.match(base.services[id].environment.EVIMED_ENGINE_MODEL_TOKEN_URL, /internal\/engines\/v1\/model-token/);
    assert.equal(overlay.services[id].volumes[0].source, "/dev/null");
    assert.equal(overlay.services[id].volumes[0].target, "/run/secrets/deepseek-api-key");
  }
});

test("the specialist job cap reaches all six engines, on a data volume they all hold writable", async () => {
  // A deployment-wide cap on specialist jobs that run at once (2026-10-04): the
  // host is shared and an engine may use 2 GB while a job runs. The cap is
  // flock-ed files on the data volume every engine mounts, so it means nothing
  // unless (a) each engine receives the lever under the name the code reads,
  // (b) each mounts that one volume writable, and (c) an operator can set it
  // from .env. Compose passes environment item by item: a lever missing from
  // one engine would leave that engine uncapped while /health on the others
  // reported a cap, and nothing would say so.
  const base = YAML.parse(await readFile(path.join(deployDir, "docker-compose.yml"), "utf8"));
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  const slots = await readFile(path.join(repoRoot, "deploy/specialist-adapter/evimed_specialist_adapter/job_slots.py"), "utf8");
  const engines = ["meta", "mr", "bibliometric", "research-topic", "peer-review", "drug-safety"];
  for (const name of ["EVIMED_SPECIALIST_MAX_CONCURRENT_JOBS", "EVIMED_SPECIALIST_SLOT_WAIT_SECONDS"]) {
    assert.match(slots, new RegExp(`"${name}"`), `job_slots.py does not read ${name}`);
  }
  for (const name of engines) {
    const service = base.services[`evimed-${name}-agent`];
    assert.equal(service.environment.EVIMED_SPECIALIST_MAX_CONCURRENT_JOBS, "${OPEN_SCIENCE_SPECIALIST_MAX_CONCURRENT_JOBS:-0}", `${name}: the cap`);
    assert.equal(service.environment.EVIMED_SPECIALIST_SLOT_WAIT_SECONDS, "${OPEN_SCIENCE_SPECIALIST_SLOT_WAIT_SECONDS:-10800}", `${name}: the wait bound`);
    assert.ok(service.volumes.includes("open-science-data:/data"), `${name} does not mount the shared data volume writable, so it cannot hold a slot`);
  }
  assert.match(example, /^OPEN_SCIENCE_SPECIALIST_MAX_CONCURRENT_JOBS=0$/m);
  assert.match(example, /^OPEN_SCIENCE_SPECIALIST_SLOT_WAIT_SECONDS=10800$/m);
  // The drug-evidence adapter answers requests and runs no jobs: it mounts the
  // volume read-only, holds no cap, and has no slot to take.
  const evidence = base.services["evimed-drug-evidence-adapter"];
  assert.ok(evidence.volumes.includes("open-science-data:/data:ro"));
  assert.equal(evidence.environment.EVIMED_SPECIALIST_MAX_CONCURRENT_JOBS, undefined);
});

test("only MR receives the read-only ancestry reference and its actual clumping executable", async () => {
  const base = (await composeFiles()).find(({ name }) => name === "docker-compose.yml");
  const services = YAML.parse(base.text).services;
  const mr = services["evimed-mr-agent"];
  assert.equal(mr.environment.EVIMED_MR_PLINK_BIN, "/usr/bin/plink1.9");
  const target = mr.environment.EVIMED_MR_LD_REFERENCE_DIR;
  assert.equal(target, "/opt/evimed/mr-ld-reference");
  const mount = mr.volumes.find((value) => value.target === target);
  assert.deepEqual(mount, { type: "bind", source: "${OPEN_SCIENCE_MR_LD_REFERENCE_HOST_DIR:-/dev/null}",
    target, read_only: true, bind: { create_host_path: false } });
  for (const [name, service] of Object.entries(services)) {
    if (name !== "evimed-mr-agent") assert.ok(!service.volumes?.some((value) => value.target === target), name);
  }
});

test("ToolUniverse service authentication stays between web and the bounded sidecar", async () => {
  const base = (await composeFiles()).find(({ name }) => name === "docker-compose.yml");
  const services = YAML.parse(base.text).services;
  const sidecar = services.tooluniverse;
  const web = services["open-science-web"];
  assert.deepEqual(sidecar.profiles, ["tooluniverse"]);
  assert.equal(sidecar.mem_limit, "512m");
  assert.equal(sidecar.memswap_limit, "512m");
  assert.equal(sidecar.cpus, 1);
  assert.deepEqual(sidecar.healthcheck.test, ["CMD", "python", "/opt/evimed-tooluniverse/sidecar.py", "check", "--full"]);
  assert.equal(sidecar.environment.TOOLUNIVERSE_API_TOKEN_FILE, web.environment.OPEN_SCIENCE_TOOLUNIVERSE_API_TOKEN_FILE);
  const holders = Object.entries(services).filter(([, service]) => service.volumes?.some(volume => volume.target === "/run/secrets/tooluniverse-api-token")).map(([name]) => name).sort();
  assert.deepEqual(holders, ["open-science-web", "tooluniverse"]);
  for (const holder of holders) assert.equal(services[holder].volumes.find(volume => volume.target === "/run/secrets/tooluniverse-api-token").read_only, true);
});


test("runtime UI proxy settings reach both processes after real Compose base and API-only interpolation", {
  skip: spawnSync("docker",["compose","version"],{stdio:"ignore"}).status !== 0 && "Docker Compose CLI required",
}, async () => {
  const base=path.join(deployDir,"docker-compose.yml"),apiOnly=path.join(deployDir,"docker-compose.api-only.yml");
  const source=await readFile(base,"utf8");
  const env={...process.env};
  // Supply only synthetic required values; never load an operator's .env.
  for(const match of source.matchAll(/\$\{([A-Z0-9_]+):\?/g))
    env[match[1]]=match[1].endsWith("_HOST_FILE") ? "/tmp/evimed-env-forwarding-fixture" : "fixture";
  env.OPEN_SCIENCE_DOCKER_SOCKET_GID="0";
  for(const overlay of [false,true])for(const value of [undefined,"true","false"]){
    if(value===undefined)delete env.OPEN_SCIENCE_RUNTIME_UI_PROXY_ENABLED;
    else env.OPEN_SCIENCE_RUNTIME_UI_PROXY_ENABLED=value;
    const result=spawnSync("docker",["compose","--env-file","/dev/null","--profile","full-product","-f",base,
      ...(overlay ? ["-f",apiOnly] : []),"config","--format","json","--no-env-resolution"],
      {env,encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    assert.equal(result.status,0,"Compose configuration must succeed without starting any service");
    const services=JSON.parse(result.stdout).services;
    const expected=value ?? (overlay ? "false" : "");
    for(const name of ["open-science-web","open-science-runtime-controller"])
      assert.equal(services[name].environment.OPEN_SCIENCE_RUNTIME_UI_PROXY_ENABLED,expected,
        `${name} receives ${String(value)} in ${overlay ? "API-only" : "base"}`);
  }
});

test("F12e: the plugin reads the platform's own evidence feed by default, at the address its cards are linked on, and an operator's own value wins", {
  skip: spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status !== 0 && "Docker Compose CLI required",
}, async () => {
  // The platform links every card on OPEN_SCIENCE_PUBLIC_URL, and the plugin keeps only the cards on the host it read the feed from (and
  // its fetcher reaches global addresses only), so the default is <public url><evidence base>/feed.json - never a compose-internal
  // address. Rendered by the real Compose, as the runtime-UI-proxy test does, from synthetic values and never an operator's .env.
  const files = ["docker-compose.yml", "docker-compose.knowledge.yml"].map((name) => path.join(deployDir, name));
  const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
  const env = { ...process.env };
  for (const key of ["EVIMED_EVIDENCE_FEED_URL", "OPEN_SCIENCE_PUBLIC_URL", "OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH"]) delete env[key];
  for (const match of sources.join("\n").matchAll(/\$\{([A-Z0-9_]+):\?/g)) env[match[1]] = match[1].endsWith("_HOST_FILE") ? "/tmp/evimed-env-forwarding-fixture" : "fixture";
  env.OPEN_SCIENCE_DOCKER_SOCKET_GID = "0";
  /** The plugin container's feed address under `values`: Compose's own reading. @param {Record<string, string>} [values] @returns {string | undefined} */
  const rendered = (values = {}) => {
    const result = spawnSync("docker", ["compose", "--env-file", "/dev/null", "--profile", "full-product", "-f", files[0], "-f", files[1], "config",
      "--format", "json", "--no-env-resolution"], { env: { ...env, ...values }, encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(result.status, 0, `Compose must render without starting anything: ${result.stderr}`);
    return JSON.parse(result.stdout).services["evimed-knowledge-plugin"].environment.EVIMED_EVIDENCE_FEED_URL;
  };
  const { EVIDENCE_PUBLIC_BASE_PATHS } = await import("@evimed/domain");
  const { evidenceCardAddress } = await import("../src/evidenceFeed.mjs");
  const { evidenceFeedJsonPath } = await import("../src/evidenceFeedRoutes.mjs");
  const { evidencePublicBase, setEvidencePublicBase } = await import("../src/evidencePublicPaths.mjs");
  const served = evidencePublicBase();
  try {
    for (const publicUrl of ["https://science.example.com", "https://203.0.113.10"]) {
      // Unset or empty base path is the code's own default, /evidence.
      assert.equal(rendered({ OPEN_SCIENCE_PUBLIC_URL: publicUrl }), `${publicUrl}/evidence/feed.json`);
      assert.equal(rendered({ OPEN_SCIENCE_PUBLIC_URL: publicUrl, OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH: "" }), `${publicUrl}/evidence/feed.json`);
      for (const base of EVIDENCE_PUBLIC_BASE_PATHS) {
        const feed = new URL(/** @type {string} */ (rendered({ OPEN_SCIENCE_PUBLIC_URL: publicUrl, OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH: base })));
        setEvidencePublicBase(base);
        assert.equal(feed.pathname, evidenceFeedJsonPath(), `${base}: the path the platform answers the feed on`);
        assert.equal(feed.origin, new URL(evidenceCardAddress(publicUrl, "ec_1")).origin, `${base}: the host the feed's cards are linked on`);
        assert.ok(feed.hostname.includes(".") || /^[\d.]+$/.test(feed.hostname), "a public host, never a compose service name");
      }
    }
    // The operator's own value wins, and nothing set (no public address to name) leaves the source off, as it was.
    const other = "https://other.example.org/evidence/feed.json";
    assert.equal(rendered({ OPEN_SCIENCE_PUBLIC_URL: "https://science.example.com", EVIMED_EVIDENCE_FEED_URL: other }), other);
    assert.equal(rendered({ OPEN_SCIENCE_PUBLIC_URL: "https://science.example.com", EVIMED_EVIDENCE_FEED_URL: "" }), "", "set to nothing: the source is off");
    assert.equal(rendered(), "");
    assert.equal(rendered({ OPEN_SCIENCE_PUBLIC_URL: "" }), "");
  } finally {
    setEvidencePublicBase(served);
  }
});

test("the research-database CA directory is a read-only directory mount of the web service alone, unset means /dev/null and no path, and every limit reaches the web API", async () => {
  const file = YAML.parse(await readFile(path.join(deployDir, "docker-compose.yml"), "utf8"), { merge: true });
  const web = file.services["open-science-web"];
  assert.equal(web.environment.OPEN_SCIENCE_RESEARCH_DB_CA_DIR, "${OPEN_SCIENCE_RESEARCH_DB_CA_HOST_DIR:+/run/evimed/research-db-ca}");
  assert.deepEqual(web.volumes.filter((/** @type {any} */ volume) => volume.target === "/run/evimed/research-db-ca"),
    [{ type: "bind", source: "${OPEN_SCIENCE_RESEARCH_DB_CA_HOST_DIR:-/dev/null}", target: "/run/evimed/research-db-ca", read_only: true, bind: { create_host_path: false } }]);
  for (const [name, service] of Object.entries(file.services)) {
    if (name === "open-science-web") continue;
    assert.ok(!JSON.stringify(/** @type {any} */ (service)).includes("research-db-ca"), `${name} must not hold the research-database CA directory`);
  }
  const { RESEARCH_DB_LIMIT_SPECS } = await import("../src/researchDbConfig.mjs");
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  assert.match(example, /^OPEN_SCIENCE_RESEARCH_DB_CA_HOST_DIR=$/m);
  for (const spec of RESEARCH_DB_LIMIT_SPECS) {
    // Value-less, so unset it is absent from the container and the code's own default stands; documented with that default.
    assert.ok(Object.hasOwn(web.environment, spec.env) && web.environment[spec.env] == null, `${spec.env} is passed value-less to the web service`);
    assert.match(example, new RegExp(`^# ${spec.env}=${spec.fallback}$`, "m"), `${spec.env} is documented with its default`);
  }
});

test("the research-database keyring is a read-only file mount of the web service alone, and unset means /dev/null and no path", async () => {
  const file = YAML.parse(await readFile(path.join(deployDir, "docker-compose.yml"), "utf8"), { merge: true });
  const web = file.services["open-science-web"];
  assert.equal(web.environment.OPEN_SCIENCE_RESEARCH_DB_KEYRING_FILE, "${OPEN_SCIENCE_RESEARCH_DB_KEYRING_HOST_FILE:+/run/secrets/research-db-keyring}");
  assert.deepEqual(web.volumes.filter((/** @type {any} */ volume) => volume.target === "/run/secrets/research-db-keyring"),
    [{ type: "bind", source: "${OPEN_SCIENCE_RESEARCH_DB_KEYRING_HOST_FILE:-/dev/null}", target: "/run/secrets/research-db-keyring", read_only: true }]);
  for (const [name, service] of Object.entries(file.services)) {
    if (name === "open-science-web") continue;
    assert.ok(!JSON.stringify(/** @type {any} */ (service)).includes("research-db-keyring"), `${name} must not hold the research-database keyring`);
  }
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  for (const name of ["OPEN_SCIENCE_RESEARCH_DB_ALLOW", "OPEN_SCIENCE_RESEARCH_DB_KEYRING_HOST_FILE"]) assert.match(example, new RegExp(`^${name}=$`, "m"));
});

test('MG3 capsule switches are documented once with their default off', async () => {
  const example = await readFile(path.join(deployDir, '.env.example'), 'utf8');
  const config = await readFile(path.join(repoRoot, 'apps/server/src/config.mjs'), 'utf8');
  for (const name of [
    'MEMORY_FORGET_REQUEST_CHECK', 'MEMORY_FORGET_TOOL_HINT', 'MEMORY_FORGET_TARGETS',
    'MEMORY_STANDING_INSTRUCTIONS', 'MEMORY_PASTED_INSTRUCTION_ROBUST',
    'METHOD_CONCISE_DISTILLATION', 'AGENT_RUN_LEDGER_ROTATION',
  ]) {
    const key = `OPEN_SCIENCE_${name}_ENABLED`;
    assert.equal(example.split(`${key}=false`).length - 1, 1, key);
    assert.equal(config.split(`boolEnv("${key}", false)`).length - 1, 1, key);
  }
});

test('method consolidation controls are documented with the defaults read by config', async () => {
  const example = await readFile(path.join(deployDir, '.env.example'), 'utf8');
  const config = await readFile(path.join(repoRoot, 'apps/server/src/config.mjs'), 'utf8');
  for (const [name, fallback] of [
    ['METHOD_CONSOLIDATION_QUEUE_ENABLED', 'false'],
    ['METHOD_CONSOLIDATION_RECALL_ENABLED', 'false'],
    ['METHOD_PENDING_RETIREMENT_MOUNT_ENABLED', 'false'],
    ['METHOD_CONSOLIDATION_MODEL_CALLS', '12'],
  ]) {
    const key = `OPEN_SCIENCE_${name}`;
    assert.equal(example.split(`${key}=${fallback}`).length - 1, 1, key);
    assert.match(config, new RegExp(`"${key}", ${fallback}\\)`), `${key}: documentation and config defaults agree`);
  }
});

/** Variables a module outside config.mjs reads that no container is handed, and why. */
const readOutsideConfigNotForAContainer = {
  // The recorded-gateway harness (`recordedGateway.mjs`): tests and evals replay or record public-source traffic; a deployment never does.
  OPEN_SCIENCE_GATEWAY_FIXTURES: "test recordings",
  OPEN_SCIENCE_GATEWAY_RECORD: "test recordings",
  // A checkout's interpreter for the data plane's helper scripts; the image's python3 is the default.
  OPEN_SCIENCE_PYTHON: "development",
};

test("E6-9 every OPEN_SCIENCE_* variable read anywhere under apps/server/src reaches a container, or says why", async () => {
  // The scan above reads config.mjs and its `*Config.mjs` modules only, and missed a read in a service module:
  // evimedEvidenceCardsService.mjs read OPEN_SCIENCE_GEO_CONTENT_API_KEY and no compose file passed it (E6 §E #9), so the
  // key could not be set from .env. The class: a read in any module, and every module config.mjs delegates to.
  const srcRoot = path.join(repoRoot, "apps/server/src");
  /** @type {Map<string, Set<string>>} */
  const read = new Map();
  const note = (/** @type {string} */ name, /** @type {string} */ file) => { if (!read.has(name)) read.set(name, new Set()); read.get(name)?.add(file); };
  const strip = (/** @type {string} */ text) => text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  let walked = 0;
  /** @param {string} directory */
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.name.endsWith(".mjs")) continue;
      walked += 1;
      const code = strip(await readFile(full, "utf8"));
      for (const match of code.matchAll(/\b(?:process\.env|env|environment)(?:\?\.|\.|\[["'])(OPEN_SCIENCE_[A-Z0-9_]+)/g)) note(match[1], path.relative(srcRoot, full));
    }
  };
  await walk(srcRoot);
  // A module config.mjs delegates to reads through a helper (`readInteger("OPEN_SCIENCE_…", env)`): every name it spells is read.
  const configSource = await readFile(path.join(srcRoot, "config.mjs"), "utf8");
  const delegates = [...configSource.matchAll(/^import .* from ["']\.\/([A-Za-z0-9]+\.mjs)["'];?$/gm)].map((match) => match[1]);
  for (const name of delegates) {
    const code = strip(await readFile(path.join(srcRoot, name), "utf8"));
    if (!/process\.env/.test(code)) continue;
    for (const match of code.matchAll(/["'](OPEN_SCIENCE_[A-Z0-9_]+)["']/g)) note(match[1], name);
  }
  assert.ok(walked >= 500, `walked ${walked} modules under apps/server/src; the scan did not walk`);
  assert.ok(delegates.includes("runtimeHostCapacity.mjs") && delegates.includes("patientMatchingConfiguration.mjs"), `config.mjs delegates to ${delegates.length} modules; the derivation did not walk`);
  assert.ok(read.size >= 300 && read.get("OPEN_SCIENCE_GEO_CONTENT_API_KEY")?.has("evimedEvidenceCardsService.mjs"),
    `read ${read.size} names; the scan of service modules did not walk`);

  const files = await composeFiles();
  const dockerfile = await readFile(path.join(deployDir, "Dockerfile"), "utf8");
  const received = new Set([
    ...files.flatMap(({ text }) => Object.values(YAML.parse(text, { merge: true })?.services ?? {}).flatMap((service) => Object.keys(service?.environment ?? {}))),
    ...[...dockerfile.matchAll(/^ENV (OPEN_SCIENCE_[A-Z0-9_]+)=/gm)].map((match) => match[1]),
  ]);
  /** @param {string} name */
  const refused = (name) => {
    const saved = process.env[name];
    process.env[name] = "x";
    try { loadConfig({ rootDir: repoRoot }); return false; }
    catch (error) { return /is not read any more/.test(String(/** @type {Error} */ (error)?.message)); }
    finally { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; }
  };
  const missing = [...read.keys()].filter((name) => !received.has(name) && !received.has(`${name}_FILE`)).sort();
  const unexplained = missing.filter((name) => !Object.hasOwn(notForTheContainer, name) && !Object.hasOwn(readOutsideConfigNotForAContainer, name)
    && !Object.hasOwn(hostSideOnly, name) && !refused(name));
  assert.deepEqual(unexplained.map((name) => `${name} (${[...(read.get(name) ?? [])].join(", ")})`), [],
    "a module reads these and no compose file passes them to any service: pass it (the value-less `KEY:` form) and document it in .env.example, or give it a row in readOutsideConfigNotForAContainer");
  for (const name of Object.keys(readOutsideConfigNotForAContainer)) {
    assert.ok(read.has(name), `${name} is exempted, and no module reads it any more; drop the row`);
    assert.ok(missing.includes(name), `${name} reaches a container now; drop the row`);
  }
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  assert.match(example, /^# OPEN_SCIENCE_GEO_CONTENT_API_KEY=$/m, "the evidence-card key is documented where an operator looks");
});
