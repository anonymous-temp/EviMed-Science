#!/usr/bin/env bash
# Put a built release in front on the serving host.
#
#   host-release-switch.sh <NEW_SHORT> [--no-prune | --plan | --allow-active | --rollback] [--maintenance-request-id=ID]
#
# `--plan` verifies qualification (and any named maintenance lease, without
# releasing it), reports work in flight without refusing, temporarily moves
# `current` to print the compose list and changed services, then restores the
# serving link on exit: the list is the thing to read before a switch that might
# touch PostgreSQL.
#
# What it holds, each line of it learnt the hard way (2026-09-14 .. 09-17):
#
#   1. `current` is moved first, and compose runs THROUGH it. Every relative
#      bind mount then reads `/srv/.../current/...`, docker resolves the link
#      each time a container starts, and a long-lived container (Prometheus,
#      Grafana, the search proxy) survives any number of later releases. Run
#      from the release directory instead, those mounts named one release by
#      absolute path, that release was pruned three cutovers later, and the
#      containers kept running on files that no longer existed — one restart
#      from not starting at all.
#   2. Only the services whose configuration differs from their running
#      container are recreated, found by comparing compose's config hash with
#      the container's label. After the first run through `current` that is
#      the four that carry release identity; PostgreSQL and the engines are
#      left alone unless their definition really changed.
#   3. The DeepSeek release receipt is minted again once web answers as the new
#      release. Recreated together with web, its first mint races web's start,
#      fails, and is not retried for twelve hours: readiness sits at 23/24.
#      And only after the backup container's start-up backup has ended: a mint
#      creates and removes a `gate-<hex>` project, the backup refuses a data
#      tree that changes under it (by design), and the two were being started
#      in the same minute — `backup_scheduler_unhealthy` for the five minutes
#      until its retry (first run of this script, 2026-09-17).
#   4. Nothing is left referring to a path that is not there. Checked, not
#      assumed, and the switch fails loudly if it is.
#   5. Old releases and their images go through release-retention.mjs, which
#      refuses anything a container still names. Never `rm -rf`: that is how
#      item 1 happened.
#   6. Item 1 had a second half (2026-09-26 audit, I3-1). Docker resolves
#      `current` once, when a container starts, so a container item 2 leaves
#      alone keeps reading the release that was current when it started —
#      and retention, which saw only `current/...` in its mounts, deleted that
#      release two switches later. Prometheus's rules and targets, Grafana's
#      dashboards and the blackbox and search configs sat at link count 0 for
#      days while every target reported up. So every running container that
#      binds through `current` and started before the move is restarted, and
#      then every bind of every running container is stat'ed from inside:
#      link count 0 means it still reads a deleted file, and the switch stops.
#   7. The probe targets follow `.env` (configure-monitoring.mjs --targets):
#      the public certificate probe was empty for as long as nobody re-ran the
#      generator with OPEN_SCIENCE_PUBLIC_HEALTH_URL set. Alertmanager's route
#      to the control plane's alert receiver is written the same way
#      (--alert-receiver, 2026-09-28): until then its only receiver was a
#      public path nginx answered 204, and every alert was dropped. Written only
#      where it changes; a changed configuration restarts an Alertmanager the
#      recreate step left running, which would otherwise read the old inode.
#   8. The runtime image carries the skill trees the manifest records
#      (check-runtime-skill-digests.mjs): a delta that forgot a tree shipped
#      the base's copy under a manifest that said otherwise.
#   9. The pages are walked after the switch (ui-walk.mjs), when the operator
#      has configured the walk; a failure says the release is live and which
#      pages regressed.
#  10. An unhealthy backup never holds the release (2026-09-26 and 09-27). Web
#      used to wait for the backup container to be healthy; a run's symlink in
#      its workspace failed the backup's start-up cycle, compose gave up on
#      web, and the site answered 502 until someone started web by hand. Web
#      now waits only for the backup to be started (docker-compose.backup.yml),
#      and the readiness wait below reads `backup` apart from every other
#      check: the switch finishes each step, prints BACKUP IS UNHEALTHY at once
#      and again as its last line, and exits non-zero — the readiness check and
#      its alert keep saying so until the backup is fixed.
#  11. A switch does not reap work in flight unless told to (2026-09-29; upgrade
#      leases 2026-12-13). The recreate step stops the runtimes, and a run in one
#      of them dies: a GEO run was lost mid-step on 2026-09-25, and the
#      acceptance battery lost one on 2026-09-28. Before `current` moves, the
#      live release is asked what is running (`/api/ops/maintenance?activity=1`,
#      loopback and the operator token, from inside its own container). An
#      upgrade (`current` exists and names another tree) requires a drained
#      maintenance lease (`--maintenance-request-id=ID`), unless `--allow-active`
#      is passed to switch without a lease (reaping active work or replacing an
#      unresponsive release; `--maintenance-request-id` and `--allow-active`
#      cannot be combined). On a first deployment or same-release restart, active
#      researcher runs or busy runtimes stop the switch unless `--allow-active`
#      is passed, and an unanswered activity probe warns rather than stops when
#      no lease id was named. `--plan` reports activity (or verifies a named
#      lease is drained) without refusing active runs or releasing the lease.
#      `--rollback` never asks the broken release and releases any leftover
#      maintenance lease through the restored release once it answers.
#  12. A release tree is its own (2026-12-11, B1-5b). The release cut by hand on 2026-12-10 held its monitoring, SearXNG
#      and memory-template files as links into the previous release's directory; retention holds a release only when a
#      container's mount names it, so the next switch would have pruned the target and the next recreate mounted a path
#      that is not there. Before anything moves, a tree with a link that points out of it (the host's shared directory
#      aside, which is never pruned) stops the switch, naming each link; release-tree-links.mjs materialize replaces
#      them by copies, and host-delta-release.sh does it before its overlay.
#  13. What composes is printed, and the host may add to it (2026-12-11). The standard files are followed by the tree's
#      own optional overlays when `.env` switches them on (docker-compose.evimed-auth.yml for
#      OPEN_SCIENCE_AUTH_MODE=evimed, docker-compose.adaptive-capacity.yml for OPEN_SCIENCE_RUNTIME_CAPACITY_MODE=adaptive,
#      docker-compose.evidence-cards.yml for an external evidence-card supplier with a credentials file), then the release's
#      private override, then — only on a host that has one — shared/ops-source-<NEW>/compose.host.override.yml, composed
#      last so the host has the final word (this host's external volumes and main-site sign-in environment: the release
#      cut by hand on 2026-12-10 ran through such an override the standard switch did not know). `--plan` prints the whole
#      list and the services it would recreate; a normal run prints the list too.
set -euo pipefail
NEW="${1:?usage: host-release-switch.sh <NEW_SHORT> [--no-prune | --plan | --allow-active | --rollback] [--maintenance-request-id=ID]}"
PRUNE=1
PLAN=0
ROLLBACK=0
ALLOW_ACTIVE=0
MAINTENANCE_REQUEST_ID=""
for arg in "${@:2}"; do
  case "$arg" in
    --maintenance-request-id=*) MAINTENANCE_REQUEST_ID="${arg#*=}" ;;
    --no-prune) PRUNE=0 ;;
    --plan) PLAN=1 ;;
    --allow-active) ALLOW_ACTIVE=1 ;;
    --rollback) ROLLBACK=1 ;;
    *) echo "unrecognized switch option"; exit 1 ;;
  esac
done
if [ -n "$MAINTENANCE_REQUEST_ID" ]; then
  [[ "$MAINTENANCE_REQUEST_ID" =~ ^[a-zA-Z0-9._:-]{1,200}$ ]] || { echo "invalid maintenance request id"; exit 1; }
  [ "$ALLOW_ACTIVE" = 0 ] || { echo "--maintenance-request-id requires a drained release and cannot be combined with --allow-active"; exit 1; }
fi
ROOT="${EVIMED_ROOT:-/srv/evimed-science}"
PROJECT="${EVIMED_COMPOSE_PROJECT:-web}"
REL="${ROOT}/releases/${NEW}"
OVERRIDE="${ROOT}/shared/ops-source-${NEW}/compose.builtin.override.yml"
HOST_OVERRIDE="${ROOT}/shared/ops-source-${NEW}/compose.host.override.yml"
OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Every call to the docker daemon is bounded: a hung daemon or container stops the switch with a name, not the operator's patience.
EXEC_TIMEOUT="${EVIMED_SWITCH_EXEC_TIMEOUT:-60}" RESTART_TIMEOUT="${EVIMED_SWITCH_RESTART_TIMEOUT:-300}"
UP_TIMEOUT="${EVIMED_SWITCH_UP_TIMEOUT:-1800}" WALK_TIMEOUT="${EVIMED_SWITCH_WALK_TIMEOUT:-3600}"
WEB_CONTAINER="${PROJECT}-open-science-web-1"
RECEIPT_CONTAINER="${PROJECT}-open-science-release-receipt-1"
BACKUP_CONTAINER="${PROJECT}-open-science-backup-1"
# Compose reads `.env` from the project directory itself. Sourcing it in bash
# must not be attempted: `OPEN_SCIENCE_OIDC_SCOPES=openid profile email` is a
# legal compose value and an illegal shell assignment.
#
# The 虚拟临床研究 statistics engine rides the `vcr` profile, and a module that is on without its engine answers every computation with
# 「计算引擎暂不可用」: so the profile list a release runs by default — the one `.env` names, or the built-in one — gets `vcr` added when
# the deployment turns the module on (`OPEN_SCIENCE_VCR_ENABLED`); it is no longer a line somebody must remember to put in `.env`. A
# deployment that leaves the module off, as the default is, starts no R image; and a list the operator exports in the shell is theirs, as it
# always was, and is used as it stands.
# --- compose profiles ---
if [ -z "${COMPOSE_PROFILES:-}" ]; then
  COMPOSE_PROFILES="$(env -u COMPOSE_PROFILES node --env-file="${REL}/OpenScience/deploy/web/.env" -e 'process.stdout.write(process.env.COMPOSE_PROFILES || "backup,monitoring,receipt")')"
  case "$(env -u OPEN_SCIENCE_VCR_ENABLED node --env-file="${REL}/OpenScience/deploy/web/.env" -e 'process.stdout.write(String(process.env.OPEN_SCIENCE_VCR_ENABLED || "").trim().toLowerCase())')" in
    true|1|yes|on) case ",${COMPOSE_PROFILES}," in *,vcr,*) ;; *) COMPOSE_PROFILES="${COMPOSE_PROFILES},vcr" ;; esac ;;
  esac
fi
export COMPOSE_PROFILES
# --- end compose profiles ---

# The backup's readiness code once the switch has read it (item 10); `ok`
# until then. Every way the switch ends after the release is live goes
# through `finish`, so an unhealthy backup is its last word and its exit.
backup_state=ok
finish() {
  if [ "$backup_state" != ok ]; then
    echo "=== RELEASE ${EXPECTED_RELEASE_ID} IS LIVE, BUT THE BACKUP IS UNHEALTHY (${backup_state}): fix it before the next backup window (docs/WEB_OPERATIONS_RUNBOOK.md, \"Evidence and Recovery\") ==="
    exit 1
  fi
  exit "$1"
}

[ -f "${REL}/OpenScience/deploy/web/release-manifest.json" ] || { echo "no release manifest under ${REL}; generate it first"; exit 1; }
[ -f "$OVERRIDE" ] || { echo "no compose override at ${OVERRIDE}"; exit 1; }

# Even --plan changes the current symlink. Check the operator's frozen
# comparison before any host mutation. An interrupted restart of the same
# tree is not an upgrade. Recovery can only return to the retained tree.
LIVE_TREE="$(readlink -f "${ROOT}/current" || true)"
TARGET_TREE="$(readlink -f "$REL")"
SAME_RELEASE=0
if [ -n "$LIVE_TREE" ] && [ "$LIVE_TREE" = "$TARGET_TREE" ]; then SAME_RELEASE=1; fi
RESEARCH_PROOF="${ROOT}/shared/ops-source-${NEW}/qualification"
MR_SOURCES=""
if [ "$ROLLBACK" = 1 ]; then
  [ "$PLAN" = 0 ] && [ -L "$ROOT/previous" ] && [ "$(readlink -f "$ROOT/previous")" = "$TARGET_TREE" ] \
    || { echo "rollback requires the retained previous release"; exit 1; }
  PRUNE=0
elif { [ -L "$ROOT/current" ] || [ -e "$ROOT/current" ]; } && [ "$SAME_RELEASE" = 0 ]; then
  # Owner 2026-12-16: releases ship on architecture, tests and live checks, not on paired A/B evaluations (receipts are labels,
  # not gates, 2026-10-04). A missing paired proof is reported and does not stop the switch; a proof that exists and fails still
  # stops it unless the owner's override file names the decision.
  if [ ! -e "$RESEARCH_PROOF/report.json" ] && [ ! -e "$RESEARCH_PROOF/plan.json" ]; then
    echo "research qualification: no paired proof for ${NEW} (label only; the switch continues)"
  elif [ -s "$RESEARCH_PROOF/OWNER-OVERRIDE" ]; then
    echo "research qualification: OWNER OVERRIDE ($(head -c 200 "$RESEARCH_PROOF/OWNER-OVERRIDE" | tr '\n' ' '))"
  else
  qualification=$(node "$OPS_DIR/research-release.mjs" verify "$RESEARCH_PROOF/report.json" "$RESEARCH_PROOF/plan.json" \
    "$LIVE_TREE/OpenScience/deploy/web/release-manifest.json" "$REL/OpenScience/deploy/web/release-manifest.json") \
    || { echo "research qualification failed; current has not moved"; exit 1; }
  MR_SOURCES=$(node -e 'const proof = JSON.parse(process.argv[1]); if (!proof.mrSources || proof.decision !== "eligible") process.exit(1); console.log(proof.mrSources)' "$qualification")
  fi
  [ "$PLAN" = 1 ] || [ "$ALLOW_ACTIVE" = 1 ] || [ -n "$MAINTENANCE_REQUEST_ID" ] \
    || { echo "an upgrade requires a named maintenance lease (--maintenance-request-id=ID) or --allow-active; current has not moved"; exit 1; }
fi

# Git-archive releases have no package installation. Prepare only the owned,
# same-release domain resolver before any host CLI imports server vocabulary.
node "${REL}/OpenScience/scripts/ops/prepare-host-ops-dependencies.mjs" --source-root "${REL}/OpenScience"

# Item 12: a release that links into another release's directory is refused before shared state changes.
node "${OPS_DIR}/release-tree-links.mjs" check "$REL" --allow "${ROOT}/shared" \
  || { echo "release ${NEW} links out of its own directory (above); replace each link by a copy: node ${OPS_DIR}/release-tree-links.mjs materialize ${REL} --allow ${ROOT}/shared"; exit 1; }

# A prepared artifact's immutable release identity need not name its staging
# directory. Refuse disagreement before shared configuration or current moves.
EXPECTED_RELEASE_ID=$(env -u OPEN_SCIENCE_RELEASE_ID node --env-file="${REL}/OpenScience/deploy/web/.env" -e '
  const fs = require("node:fs");
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const id = manifest.app?.releaseId;
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)
    || id !== process.env.OPEN_SCIENCE_RELEASE_ID) throw new Error("release_identity_mismatch");
  process.stdout.write(id);
' "${REL}/OpenScience/deploy/web/release-manifest.json")

# The host preflight may have run before another job pruned an image.
# Recheck the exact candidate on the same daemon Compose will use, before changing shared state.
node "${REL}/OpenScience/scripts/ops/verify-release-images.mjs" "--manifest=${REL}/OpenScience/deploy/web/release-manifest.json"

# Validate the optional executor before moving current or changing host state.
RESULT_REPLAY=$(node --env-file="${REL}/OpenScience/deploy/web/.env" --input-type=module -e '
  const { resultReplayDeployment } = await import(process.argv[1]);
  process.stdout.write(resultReplayDeployment(process.env) ? "enabled" : "disabled");
' "${REL}/OpenScience/scripts/ops/result-replay-deployment.mjs")

echo "=== production state follows the release ==="
# The engine's configuration is a rendering of this release's code (its memory types among it: 2026-11-08, people and notes made
# twelve, the stored ov.conf still said ten and native memory degraded behind a green readiness). Checked here, while the old release
# is still in front; the stored rendering is regenerated by configure-production-state.mjs, which reuses every secret.
if ! node --env-file="${REL}/OpenScience/deploy/web/.env" "${REL}/OpenScience/scripts/ops/configure-production-state.mjs" --check; then
  echo "production state does not follow ${NEW}: move the stored OpenViking configuration (OPEN_SCIENCE_OPENVIKING_CONF_HOST_FILE) aside, run"
  echo "  node --env-file=${REL}/OpenScience/deploy/web/.env ${REL}/OpenScience/scripts/ops/configure-production-state.mjs"
  echo "and switch again; nothing has moved"
  exit 1
fi

echo "=== probe targets follow .env ==="
# In the new release's own tree and before anything moves: an invalid URL in
# `.env` stops the switch while the old release is still in front.
node --env-file="${REL}/OpenScience/deploy/web/.env" "${REL}/OpenScience/scripts/ops/configure-monitoring.mjs" --targets
echo "=== alert receiver follows the release ==="
ALERT_RECEIVER_RESULT=$(node --env-file="${REL}/OpenScience/deploy/web/.env" "${REL}/OpenScience/scripts/ops/configure-monitoring.mjs" --alert-receiver --json)
echo "  ${ALERT_RECEIVER_RESULT}"
alert_config_changed=0
if printf '%s' "$ALERT_RECEIVER_RESULT" | grep -q '"changed":\[".*alertmanager\.json'; then alert_config_changed=1; fi

echo "=== work in flight (item 11) ==="
if [ "$ROLLBACK" = 1 ]; then
  echo "  rollback: skipping live activity check on outgoing release"
else
  ACTIVITY=$(timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" node -e '
    const fs = require("node:fs");
    const file = process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE;
    const token = (file ? fs.readFileSync(file, "utf8") : process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN || "").trim();
    const expectedLease = process.argv[1] || "";
    const maxSamples = Math.max(1, Math.min(10, Number(process.argv[2] || 3) || 3));
    const delayMs = Math.max(0, Math.min(5000, Number(process.argv[3] || 1000) || 1000));
    const counts = ["activeMutations", "activeCommands", "activeTasks", "backgroundOperations", "runningAgentRuns",
      "runningProductJobs", "pendingPromptAdmissions", "activeDatabaseSessions", "busyRuntimes", "unknownRuntimes", "unknown"];
    const nonDbCounts = counts.filter((key) => key !== "activeDatabaseSessions");
    const allZero = (values, keys) => values && keys.every((key) => values[key] === 0)
      && Object.entries(values).every(([key, value]) => Number.isSafeInteger(value) && (key === "activeDatabaseSessions" && keys === nonDbCounts ? value >= 0 : value === 0));
    const onlyDbSessions = (a, b) => allZero(a, nonDbCounts) && allZero(b, nonDbCounts)
      && ((a.activeDatabaseSessions ?? 0) > 0 || (b.activeDatabaseSessions ?? 0) > 0);
    const sampleOnce = () => fetch("http://127.0.0.1:8787/api/ops/maintenance?activity=1", { headers: { authorization: "Bearer " + token } })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)));
    (async () => {
      let body;
      for (let attempt = 1; attempt <= maxSamples; attempt += 1) {
        body = await sampleOnce();
        const a = body.data.activity;
        const b = body.data.blockers;
        const expiresAt = Date.parse(body.data.lease?.expiresAt);
        if (!expectedLease) break;
        const leaseOwned = body.data.state === "idle" && body.data.lease?.requestId === expectedLease
          && Number.isFinite(expiresAt) && expiresAt > Date.now();
        if (leaseOwned && allZero(a, counts) && allZero(b, counts)) break;
        if (leaseOwned && attempt < maxSamples && onlyDbSessions(a, b)) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        throw new Error("maintenance is not owned and drained: " + JSON.stringify({ state: body.data.state, lease: body.data.lease, activity: a, blockers: b, attempt }));
      }
      const a = body.data.activity;
      // `interactive`: the runs and runtimes of projects a researcher owns (maintenanceService.interactiveActivity). When
      // the live release says so, the platform own background work and its leased jobs are reported and do not refuse
      // a switch; a release that does not say (older, or its inspection failed) is asked about everything, as before.
      const i = body.data.interactive;
      const scoped = i && Number.isSafeInteger(i.runningAgentRuns) && Number.isSafeInteger(i.busyRuntimes);
      console.log([scoped ? i.runningAgentRuns : a.runningAgentRuns, a.runningProductJobs, scoped ? i.busyRuntimes : a.busyRuntimes,
        scoped ? "interactive" : "all"].join(" "));
    })().catch((error) => { console.log("unknown " + error.message); });' "$MAINTENANCE_REQUEST_ID" "${EVIMED_SWITCH_ACTIVITY_SAMPLES:-3}" "${EVIMED_SWITCH_ACTIVITY_SAMPLE_DELAY_MS:-1000}" 2>/dev/null || echo "unknown no-web-container")
  if ! [[ "$ACTIVITY" =~ ^[0-9]+\ [0-9]+\ [0-9]+(\ interactive|\ all)?$ || "$ACTIVITY" == unknown\ * ]]; then ACTIVITY="unknown ${ACTIVITY:-no answer}"; fi
  # The scope token is optional (a release that predates it prints three numbers, and means `all`).
  ACTIVITY_SCOPE=all
  case "$ACTIVITY" in
    [0-9]*" interactive") ACTIVITY_SCOPE=interactive; ACTIVITY="${ACTIVITY% interactive}" ;;
    [0-9]*" all") ACTIVITY="${ACTIVITY% all}" ;;
  esac
  case "$ACTIVITY" in
    unknown*)
      if [ -n "$MAINTENANCE_REQUEST_ID" ]; then
        echo "  REFUSED: maintenance activity is unknown (${ACTIVITY#unknown }); current has not moved"
        exit 3
      fi
      echo "  WARNING: could not read the live release's activity (${ACTIVITY#unknown }); switching without the check" ;;
    "0 0 0") echo "  nothing in flight" ;;
    *)
      read -r active_runs active_jobs busy_runtimes <<<"$ACTIVITY"
      # Interactive scope: only runs and runtimes of a researcher's projects would be reaped. A leased product job is
      # re-claimed when its lease runs out, so on its own it is named and does not refuse (2026-10-05: four refusals at
      # 05:00 while learning jobs ran).
      if [ "$ACTIVITY_SCOPE" = interactive ] && [ "$active_runs" = 0 ] && [ "$busy_runtimes" = 0 ]; then
        echo "  ${active_jobs} product job(s) in flight: they are leased, and resume after the switch; the platform's own background work does not hold a release"
      elif [ "$PLAN" = 1 ]; then
        echo "  ${active_runs} agent run(s), ${active_jobs} product job(s), ${busy_runtimes} busy runtime(s) in flight; --plan: nothing will be reaped"
      elif [ "$ALLOW_ACTIVE" = 1 ]; then
        echo "  ${active_runs} agent run(s), ${active_jobs} product job(s), ${busy_runtimes} busy runtime(s) in flight; --allow-active: switching anyway"
      else
        echo "  REFUSED: ${active_runs} agent run(s), ${active_jobs} product job(s), ${busy_runtimes} busy runtime(s) in flight would be reaped."
        echo "  Wait for them, or pass --allow-active. Nothing has moved; ${NEW} is still staged."
        exit 3
      fi
      ;;
  esac
fi
# The release this switch replaces is named `previous`, beside `current`, before `current` moves (2026-12-11): retention orders
# releases by the build time their manifests record, a tree cut outside these scripts carries none and sorts oldest, and the weekly
# timer would have deleted the one release a rollback goes back to. A plan moves `current` only to look and leaves `previous` alone.
OUTGOING="$(readlink -f "${ROOT}/current" 2>/dev/null || true)"
[ "$OUTGOING" = "$LIVE_TREE" ] || { echo "current changed during preflight"; exit 1; }
if [ "$PLAN" -eq 0 ] && [ "$ROLLBACK" = 0 ] && [ -n "$OUTGOING" ] && [ -d "$OUTGOING" ] && [ "$OUTGOING" != "$(readlink -f "$REL")" ]; then
  ln -sfn "$OUTGOING" "${ROOT}/previous.next"
  node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "${ROOT}/previous.next" "${ROOT}/previous"
  echo "=== previous -> $(basename "$OUTGOING") ==="
fi
# Compose must resolve binds through current even during a plan. Leaving it
# on the candidate makes a later upgrade look like an unqualified restart.
# Restore the old target on normal exit and on a failed composition. Never
# overwrite a different operator's move. Hold the deployment lock throughout.
if [ "$PLAN" = 1 ] && [ -L "${ROOT}/current" ] && [ "$OUTGOING" != "$TARGET_TREE" ]; then
  restore_after_plan() {
    [ "$(readlink -f "${ROOT}/current")" = "$TARGET_TREE" ] || return 0
    ln -sfn "$OUTGOING" "${ROOT}/current.next"
    node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "${ROOT}/current.next" "${ROOT}/current"
    echo "=== plan restored current -> $(basename "$OUTGOING") ==="
  }
  trap restore_after_plan EXIT
fi
echo "=== current -> ${NEW} ==="
ln -sfn "$REL" "${ROOT}/current.next"
# Both names are in the same directory: rename replaces the link atomically
# without following it, on the Linux host and in local macOS release tests.
node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "${ROOT}/current.next" "${ROOT}/current"
readlink -f "${ROOT}/current"
# Whole seconds, floored: a container started in the same second as the move
# counts as started after it, and it did resolve the new link.
SWITCHED_AT=$(date -u +%s)

# The running containers that bind a path through `current` and started before
# it moved: each still reads the release that was current when it started.
# The receipt container is left to the mint below, which restarts it anyway
# and must not race web's start (item 3).
stale_binders() {
  local container started
  for container in $(docker ps --filter "label=com.docker.compose.project=${PROJECT}" --format '{{.Names}}'); do
    [ "$container" = "$RECEIPT_CONTAINER" ] && continue
    docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}{{println}}{{end}}{{end}}' "$container" \
      | grep -q "^${ROOT}/current/" || continue
    # A start time that does not parse reads as "before": restarting is the
    # safe answer, reading a deleted file is not.
    started=$(date -u -d "$(docker inspect -f '{{.State.StartedAt}}' "$container")" +%s 2>/dev/null || echo 0)
    [ "$started" -lt "$SWITCHED_AT" ] && echo "$container"
  done
  return 0
}

cd "${ROOT}/current/OpenScience/deploy/web"
COMPOSE=(docker compose -p "$PROJECT"
  -f docker-compose.yml -f docker-compose.ingestion.yml -f docker-compose.local-auth.yml
  -f docker-compose.backup.yml -f docker-compose.receipt.yml -f docker-compose.monitoring.yml)
# The knowledge-source plugin (plan ch.14) runs only where the deployment names
# its image. Read off `.env` with grep for the reason given above; before the
# private override; the keyless security overlay must follow that override.
if grep -qE '^EVIMED_KNOWLEDGE_PLUGIN_IMAGE=.+' .env; then COMPOSE+=(-f docker-compose.knowledge.yml); fi
# The tree's own optional overlays, when `.env` switches them on (item 13). The EviMed sign-in overlay follows local-auth,
# whose mode it replaces (WEB_DEPLOYMENT.md: apply it last of the standard files); a switch that composes it says so.
# `.env` is the source: `node --env-file` never overrides a variable the caller already exports, so it is unset for the read.
env_true() { env -u "$1" node --env-file=.env -e 'process.exit(["1","true","yes"].includes(String(process.env[process.argv[1]] || "").trim().toLowerCase()) ? 0 : 1)' "$1"; }
env_is() { env -u "$1" node --env-file=.env -e 'process.exit(String(process.env[process.argv[1]] || "").trim().toLowerCase() === process.argv[2] ? 0 : 1)' "$1" "$2"; }
env_set() { env -u "$1" node --env-file=.env -e 'process.exit(String(process.env[process.argv[1]] || "").trim() ? 0 : 1)' "$1"; }
# The overlay REPLACES the sign-in mode (EviMed accounts only, no self-registration, no bootstrap account), so it follows the
# mode the deployment chose and nothing else. The main-site sign-in offered beside local accounts
# (OPEN_SCIENCE_EVIMED_AUTH_ENABLED=true with OPEN_SCIENCE_AUTH_MODE=local, production since 2026-12-10) composes nothing:
# keyed on that switch, the first standard release would have locked every local account out.
if env_is OPEN_SCIENCE_AUTH_MODE evimed; then COMPOSE+=(-f docker-compose.evimed-auth.yml); fi
if env_is OPEN_SCIENCE_RUNTIME_CAPACITY_MODE adaptive; then COMPOSE+=(-f docker-compose.adaptive-capacity.yml); fi
if env_is OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER external && env_set OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE; then COMPOSE+=(-f docker-compose.evidence-cards.yml); fi
COMPOSE+=(-f "$OVERRIDE")
if [ "$RESULT_REPLAY" = enabled ]; then COMPOSE+=(-f docker-compose.result-replay.yml); fi
if node --env-file=.env -e 'process.exit(["1","true","yes"].includes(String(process.env.OPEN_SCIENCE_MANAGED_BROWSER_ENABLED || "").toLowerCase()) ? 0 : 1)'; then
  COMPOSE+=(-f docker-compose.browser.yml)
fi
if grep -qE '^OPEN_SCIENCE_VCR_BACKUP_STATUS_HOST_DIR=.+' .env; then COMPOSE+=(-f docker-compose.vcr-backup.yml); fi
# The opt-in RSI serving layer binds the deployment's private records directory into the web service and points the server at its
# configuration file; the overlay is composed only where the deployment names that directory (it refuses to resolve without one).
if grep -qE '^OPEN_SCIENCE_RSI_CONFIG_HOST_DIR=.+' .env; then COMPOSE+=(-f docker-compose.rsi.yml); fi
# The patient-matching plugin's contained worker and its release directory, where the deployment names the worker's image.
if grep -qE '^PATIENT_MATCHING_WORKER_IMAGE=.+' .env; then COMPOSE+=(-f docker-compose.patient-matching.yml); fi
if node --env-file=.env -e 'process.exit(["1","true","yes"].includes(String(process.env.OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED || "").toLowerCase()) ? 0 : 1)'; then
  COMPOSE+=(-f docker-compose.engine-keyless.yml)
fi
# This host's own override, last: present on a host that needs one (external volumes, sign-in environment), absent elsewhere.
if [ -f "$HOST_OVERRIDE" ]; then COMPOSE+=(-f "$HOST_OVERRIDE"); fi
echo "=== compose files, in order ==="
for ((index = 0; index < ${#COMPOSE[@]}; index++)); do
  [ "${COMPOSE[$index]}" = "-f" ] && echo "  ${COMPOSE[$((index + 1))]}"
done

echo "=== which services differ from what is running ==="
# Captured first: a composition that does not resolve must stop the switch
# here, not read as "nothing changed" and wait five minutes for a web
# container nobody recreated.
hashes=$(timeout "$EXEC_TIMEOUT" "${COMPOSE[@]}" config --hash '*')
[ -n "$hashes" ] || { echo "compose resolved no services; refusing"; exit 1; }
changed=()
receipt_changed=0
while read -r service hash; do
  [ -n "$service" ] || continue
  container=$(docker ps -a --filter "label=com.docker.compose.project=${PROJECT}" --filter "label=com.docker.compose.service=${service}" --format '{{.Names}}' | head -1)
  have=""
  [ -n "$container" ] && have=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$container")
  if [ "$have" != "$hash" ]; then
    if [ "$service" = "open-science-release-receipt" ]; then
      receipt_changed=1
      echo "  deferred until admission resumes: ${service}"
    else
      changed+=("$service")
      echo "  changed: ${service}"
    fi
  fi
done <<< "$hashes"
echo "  ${#changed[@]} service(s) to recreate"
echo "  $(printf '%s\n' "$hashes" | grep -c .) service(s) resolved from the files above"
if [ "$PLAN" -eq 1 ]; then
  echo "=== services that would be recreated: ${changed[*]:-none} ==="
  echo "=== running containers that bind through current (restarted unless recreated above) ==="
  stale_binders | sed 's/^/  /'
  echo "=== plan only: nothing recreated; current now names ${NEW} ==="
  exit 0
fi

if [ "${#changed[@]}" -gt 0 ]; then
  echo "=== recreate them ==="
  timeout "$UP_TIMEOUT" "${COMPOSE[@]}" up -d --no-build --pull never --no-deps "${changed[@]}"
fi

echo "=== restart what still reads the previous release through current ==="
restarted=()
while read -r container; do
  [ -n "$container" ] || continue
  timeout "$RESTART_TIMEOUT" docker restart "$container" >/dev/null
  restarted+=("$container")
  echo "  restarted: ${container}"
done < <(stale_binders)
echo "  ${#restarted[@]} container(s) restarted"
# Alertmanager reads its configuration from the shared secrets directory, not
# through `current`, so the loop above never sees it: a configuration the
# receiver step rewrote reaches a container that was not recreated only by a
# restart.
if [ "$alert_config_changed" -eq 1 ] && ! printf '%s\n' "${changed[@]:-}" | grep -qx alertmanager; then
  alertmanager_container=$(docker ps --filter "label=com.docker.compose.project=${PROJECT}" --filter "label=com.docker.compose.service=alertmanager" --format '{{.Names}}' | head -1)
  if [ -n "$alertmanager_container" ]; then
    timeout "$RESTART_TIMEOUT" docker restart "$alertmanager_container" >/dev/null
    restarted+=("$alertmanager_container")
    echo "  restarted: ${alertmanager_container} (its configuration changed)"
  fi
fi

echo "=== mint the release receipt once web serves ${EXPECTED_RELEASE_ID} ==="
web_healthy=0
for _ in $(seq 1 60); do
  if timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" node -e 'fetch("http://127.0.0.1:8787/api/health").then(r=>r.ok?r.json():Promise.reject()).then(j=>process.exit(j.data&&j.data.releaseId===process.argv[1]?0:1)).catch(()=>process.exit(1))' "$EXPECTED_RELEASE_ID"; then web_healthy=1; break; fi
  sleep 5
done
[ "$web_healthy" = 1 ] || { echo "new release did not become healthy; keeping maintenance and old releases"; exit 1; }
# The backup's start-up cycle, if that container was recreated or restarted:
# wait for it to say how it ended, so the mint below does not change the tree
# under it.
if printf '%s\n' "${changed[@]:-}" "${restarted[@]:-}" | grep -qxE "open-science-backup|${BACKUP_CONTAINER}"; then
  since=$(docker inspect -f '{{.State.StartedAt}}' "$BACKUP_CONTAINER")
  for _ in $(seq 1 60); do
    docker logs --since "$since" "$BACKUP_CONTAINER" 2>&1 | grep -qE '"event":"backup\.(completed|failed)"' && break
    sleep 5
  done
fi
# The web check validates adapter configuration. An empty reference index
# can still leave all web checks green. Probe from the web network before
# releasing a drain. Never obstruct recovery to the retained release.
if [ "$ROLLBACK" = 0 ] && [ "$SAME_RELEASE" = 1 ]; then
  echo "=== report research services on same-release restart ==="
  if services_report=$(timeout "$EXEC_TIMEOUT" docker exec -i "$WEB_CONTAINER" node --input-type=module - --check-research-services "" <"$OPS_DIR/research-services.mjs" 2>&1); then
    [ -n "$services_report" ] && echo "  ${services_report}"
  else
    not_ready=$(node -e '
      try {
        const bad = JSON.parse(process.argv[1]).filter(r => r.status !== "ready").map(r => r.service + " (" + r.status + ")");
        process.stdout.write(bad.length ? bad.join(", ") : (process.argv[1].trim() || "probe failed"));
      } catch { process.stdout.write(process.argv[1].trim() || "probe unavailable"); }
    ' "$services_report")
    echo "  WARNING: research services not ready: ${not_ready} (same-release restart continues)"
  fi
elif [ "$ROLLBACK" = 0 ]; then
  echo "=== verify research services before admission ==="
  services_ready=0
  for attempt in 1 2 3; do
    if timeout "$EXEC_TIMEOUT" docker exec -i "$WEB_CONTAINER" node --input-type=module - --check-research-services "$MR_SOURCES" <"$OPS_DIR/research-services.mjs"; then
      services_ready=1
      break
    fi
    if [ "$attempt" != 3 ]; then sleep 5; fi
  done
  [ "$services_ready" = 1 ] || { echo "research services unavailable; maintenance has not been released, retain previous images and recover"; exit 1; }
fi
release_lease_command() {
  local id="${1:-}"
  if [ -n "$id" ]; then
    printf "docker exec %s node -e 'const fs=require(\"node:fs\"),f=process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE,t=(f?fs.readFileSync(f,\"utf8\"):process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN||\"\").trim();fetch(\"http://127.0.0.1:8787/api/ops/maintenance\",{method:\"POST\",headers:{authorization:\"Bearer \"+t,\"content-type\":\"application/json\"},body:JSON.stringify({action:\"release\",requestId:process.argv[1]})}).then(async r=>{const b=await r.json().catch(()=>({}));console.log(r.status||200,JSON.stringify(b));process.exit(r.ok&&b.data?.state===\"open\"&&b.data?.lease===null?0:1)})' %q\n" "$WEB_CONTAINER" "$id"
  else
    printf "docker exec %s node -e 'const fs=require(\"node:fs\"),f=process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE,t=(f?fs.readFileSync(f,\"utf8\"):process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN||\"\").trim(),h={authorization:\"Bearer \"+t,\"content-type\":\"application/json\"},u=\"http://127.0.0.1:8787/api/ops/maintenance\";(async()=>{const id=(await(await fetch(u,{headers:h})).json()).data?.lease?.requestId;if(!id)return console.log(\"open\");const r=await fetch(u,{method:\"POST\",headers:h,body:JSON.stringify({action:\"release\",requestId:id})});const b=await r.json().catch(()=>({}));console.log(r.status||200,JSON.stringify(b));process.exit(r.ok&&b.data?.state===\"open\"&&b.data?.lease===null?0:1)})()'\n" "$WEB_CONTAINER"
  fi
}
# A deployment wrapper acquires and drains this durable lease before moving
# current. Release only its own lease, after the new application is healthy,
# so the live model receipt and page walk can use normal task admission. On a
# rollback, clear any leftover lease through the restored release once it answers.
if [ "$ROLLBACK" = 1 ]; then
  if rollback_lease=$(timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" node -e '
    const fs = require("node:fs");
    const file = process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE;
    const token = (file ? fs.readFileSync(file, "utf8") : process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN || "").trim();
    (async () => {
      const endpoint = "http://127.0.0.1:8787/api/ops/maintenance";
      const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
      const beforeResponse = await fetch(endpoint, { headers, signal: AbortSignal.timeout(10000) });
      if (!beforeResponse.ok) throw new Error("status");
      const before = await beforeResponse.json();
      const activeId = before?.data?.lease?.requestId || "";
      if (!activeId && before?.data?.state === "open") { console.log("open"); return; }
      if (!activeId) throw new Error("unknown-lease");
      const requested = process.argv[1] || activeId;
      if (requested !== activeId) { console.log("lease:" + activeId); process.exit(1); }
      const response = await fetch(endpoint, {
        method: "POST", headers, body: JSON.stringify({ action: "release", requestId: activeId }), signal: AbortSignal.timeout(10000)
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.data?.state !== "open" || body.data?.lease !== null) {
        console.log("lease:" + activeId);
        process.exit(1);
      }
      console.log("released:" + activeId);
    })().catch(() => {
      if (process.argv[1]) console.log("lease:" + process.argv[1]);
      process.exit(1);
    });' "$MAINTENANCE_REQUEST_ID"); then
    case "$rollback_lease" in
      released:*) echo "=== released leftover maintenance lease (${rollback_lease#released:}) after rollback ===" ;;
    esac
  else
    lease_to_release=""
    case "${rollback_lease:-}" in lease:*) lease_to_release="${rollback_lease#lease:}" ;; esac
    if [ -z "$lease_to_release" ] && [ -n "$MAINTENANCE_REQUEST_ID" ]; then lease_to_release="$MAINTENANCE_REQUEST_ID"; fi
    echo "maintenance lease release failed after rollback; receipt was not minted. Release the lease with:"
    echo "  $(release_lease_command "$lease_to_release")"
    exit 1
  fi
elif [ -n "$MAINTENANCE_REQUEST_ID" ]; then
  echo "=== resume admission after the drained switch ==="
  timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" node -e '
    const fs = require("node:fs");
    const file = process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE;
    const token = (file ? fs.readFileSync(file, "utf8") : process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN || "").trim();
    (async () => {
      const manifest = JSON.parse(fs.readFileSync(process.env.OPEN_SCIENCE_RELEASE_MANIFEST_FILE, "utf8"));
      if (manifest.app.releaseId !== process.argv[2] || manifest.source.revision !== process.env.OPEN_SCIENCE_SOURCE_REVISION) throw new Error();
      const endpoint = "http://127.0.0.1:8787/api/ops/maintenance";
      const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
      const beforeResponse = await fetch(endpoint, { headers, signal: AbortSignal.timeout(10000) });
      const before = await beforeResponse.json();
      const expiresAt = Date.parse(before.data?.lease?.expiresAt);
      if (!beforeResponse.ok || !["idle", "draining"].includes(before.data?.state) || before.data.lease?.requestId !== process.argv[1]
        || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error();
      const response = await fetch(endpoint, {
        method: "POST", headers, body: JSON.stringify({ action: "release", requestId: process.argv[1] }), signal: AbortSignal.timeout(10000)
      });
      const body = await response.json();
      if (!response.ok || body.data?.state !== "open" || body.data?.lease !== null) process.exit(1);
    })().catch(() => process.exit(1));' "$MAINTENANCE_REQUEST_ID" "$EXPECTED_RELEASE_ID" || { echo "maintenance lease release failed; receipt was not minted"; exit 1; }
fi
# The receipt scheduler mints immediately when it starts. Recreate it only
# after admission resumes, not with the initial batch of changed services.
if [ "$receipt_changed" = 1 ]; then
  timeout "$UP_TIMEOUT" "${COMPOSE[@]}" up -d --no-build --pull never --no-deps open-science-release-receipt
fi
# Two mints at most. The receipt is a live kernel chain against the provider,
# and one chain can fail for a reason that is not the release: on 2026-09-21
# two of three releases needed the receipt container restarted by hand, each
# time because a call the kernel had read whole was booked `uncertain` (the
# gateway waited for DeepSeek to close a body the kernel had already dropped;
# fixed in modelGateway.mjs). A second mint is what a person did then; a
# second failure is a real one and stops the switch before retention.
for mint in 1 2; do
  if [ "$mint" != 1 ] || [ "$receipt_changed" != 1 ]; then timeout "$RESTART_TIMEOUT" docker restart "$RECEIPT_CONTAINER" >/dev/null; fi
  # Eight minutes: long enough for the backup scheduler's own five-minute retry,
  # should its start-up cycle have failed on the first mint attempt after all.
  # The line reads `<ok|notok> <checks> <failing checks but backup, or -> backup=<ok|code>`:
  # `ok` is every check but the backup (item 10), which is read on its own.
  for _ in $(seq 1 80); do
    ready=$(timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" node -e "fetch('http://127.0.0.1:8787/api/ready').then(r=>r.json()).then(j=>{const c=j.data.checks;const bad=Object.keys(c).filter(k=>k!=='backup'&&c[k]&&c[k].ok===false);const b=c.backup&&c.backup.ok===false?(c.backup.code||'failed'):'ok';console.log([bad.length?'notok':'ok',Object.keys(c).length,bad.join(',')||'-','backup='+b].join(' '))}).catch(()=>console.log('unreachable'))" 2>/dev/null || echo unreachable)
    case "$ready" in "ok "*" backup=ok") break ;; esac
    sleep 6
  done
  # Only the receipt (`modelGateway`) earns the second mint; anything else
  # failing is not something minting again can change.
  case "$ready" in "notok "*" modelGateway backup="*) [ "$mint" -eq 1 ] && echo "receipt did not mint (${ready}); minting once more" && continue ;; esac
  break
done
echo "readiness: ${ready}"
case "$ready" in *" backup="*) backup_state="${ready##* backup=}" ;; esac
if [ "$backup_state" != ok ]; then
  echo "=== BACKUP IS UNHEALTHY (${backup_state}): the site is served regardless and the switch goes on; readiness and OpenScienceReadinessCheckFailed{check=\"backup\"} keep saying so until it is fixed ==="
fi

echo "=== nothing refers to a path that is not there ==="
# A bind source, and the compose directory a container was created from: the
# second is what it would be recreated from, and a container whose definition
# is gone can be restarted but not rebuilt as it was.
missing=0
for container in $(docker ps -a --filter "label=com.docker.compose.project=${PROJECT}" --format '{{.Names}}'); do
  created_from=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
  if [ -n "$created_from" ] && [ ! -d "$created_from" ]; then echo "  MISSING ${container}: created from ${created_from}"; missing=$((missing + 1)); fi
  while IFS= read -r source; do
    [ -n "$source" ] || continue
    if [ ! -e "$source" ]; then echo "  MISSING ${container}: ${source}"; missing=$((missing + 1)); fi
  done < <(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}{{println}}{{end}}{{end}}' "$container")
done
[ "$missing" -eq 0 ] || { echo "${missing} bind source(s) do not exist; fix before pruning anything"; exit 1; }
echo "  every bind source and compose directory exists"

echo "=== no running container reads a deleted file ==="
# The path existing on the host is not the question (item 6): a container
# holds the file it resolved at start, and a deleted one still reads — as the
# old bytes, or as an empty directory. Link count 0, asked inside, is that.
deleted=0; verified=0; unverified=0
for container in $(docker ps --filter "label=com.docker.compose.project=${PROJECT}" --format '{{.Names}}'); do
  while IFS= read -r destination; do
    [ -n "$destination" ] || continue
    links=$(timeout "$EXEC_TIMEOUT" docker exec "$container" stat -c %h "$destination" 2>/dev/null || true)
    case "$links" in
      0) echo "  DELETED ${container}: ${destination} (link count 0 — it still reads a release that is gone; restart it)"; deleted=$((deleted + 1)) ;;
      ''|*[!0-9]*) echo "  unverified ${container}: ${destination} (no stat in the container)"; unverified=$((unverified + 1)) ;;
      *) verified=$((verified + 1)) ;;
    esac
  done < <(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Destination}}{{println}}{{end}}{{end}}' "$container")
done
[ "$deleted" -eq 0 ] || { echo "${deleted} bind(s) read a deleted file; the switch is not done until those containers are restarted"; exit 1; }
# Nothing to verify is not "verified": no running container of the project means the release is not serving.
[ $((verified + unverified)) -gt 0 ] || { echo "no bind of any running container of project ${PROJECT} was found; nothing is serving ${EXPECTED_RELEASE_ID}"; exit 1; }
echo "  ${verified} bind(s) verified live inside their containers, ${unverified} unverified"

# `ok` here is every check but the backup (item 10): a failing backup is
# reported, not a reason to keep the old releases or skip the walk.
case "$ready" in ok*) ;; *) echo "readiness is not ok; leaving old releases in place"; exit 1 ;; esac

echo "=== the runtime image carries the skill trees the manifest records ==="
(cd "${ROOT}/current/OpenScience" && node scripts/ops/check-runtime-skill-digests.mjs deploy/web/release-manifest.json) \
  || { echo "the runtime image does not match this release's manifest; leaving old releases in place"; exit 1; }

if [ "$PRUNE" -eq 1 ]; then
  echo "=== retention ==="
  (cd "${ROOT}/current/OpenScience" && node scripts/ops/release-retention.mjs prune "${ROOT}/releases" --keep 2 --images --apply)
  rm -rf -- "${ROOT}/build/${NEW}"
  for ops in "${ROOT}"/shared/ops-source-*; do
    [ -d "$ops" ] || continue
    rev="${ops##*ops-source-}"
    [ -d "${ROOT}/releases/${rev}" ] || { rm -rf -- "$ops"; echo "removed ${ops}"; }
  done
fi
echo "=== switched to ${EXPECTED_RELEASE_ID} ==="

# The post-release walk of the live pages (item 9), in a throwaway container of
# the release's own runtime image: it has the Node, Chromium and the Playwright
# driver the walk needs, and the host has none of them. It signs in as nobody:
# the walk registers an account of its own through the product's self-
# registration, walks as it, and deletes it through the product at the end (a
# deletion it cannot do is a FAIL line naming the account and a failed walk), so
# `shared/ui-walk.env` holds the address and the switches and no account or
# password. The walk aborts every `start_runtime` (the chat page's own is let
# through when it is asked for), and writes its report and screenshots to
# `shared/ui-walk/<release>/`. The container is on docker's default bridge network, never the host's: on the host network
# Chromium sees ERR_NETWORK_CHANGED the moment the walk account's first runtime container adds its interface, aborts the frame load
# and the chat page times out; the public origin the walk reads is reachable from the bridge (rehearsed 2026-10-25). After retention on purpose: the walk judges the
# pages, not whether the switch may finish, and its failure leaves the release
# in front — it says so, and exits non-zero. It is always the whole walk:
# `OPEN_SCIENCE_WALK_ONLY` (a partial walk, for the one who changed a page) is
# emptied here whatever ui-walk.env says, and so are the two settings that name
# an account (the production walk refuses them: an old file must not decide whom
# the release walk signs in as). The walk's file and every file it imports, directly or through another
# (`throwaway-account.mjs`, which imports `connectRetry.mjs`), are mounted side by side.
WALK_ENV="${ROOT}/shared/ui-walk.env"
if [ ! -f "$WALK_ENV" ]; then
  echo "=== UI WALK NOT RUN: ${WALK_ENV} is missing (docs/WEB_OPERATIONS_RUNBOOK.md, \"Post-release UI walk\") ==="
  finish 0
fi
echo "=== walk the live pages ==="
# The walk image only supplies Chromium, Playwright and Node; under the 0.3 runtime image (Node 24.24) Playwright's request
# context answered "socket hang up" on registration (2026-12-16), so an operator may name a known-good image.
walk_image="${EVIMED_SWITCH_WALK_IMAGE:-$(timeout "$EXEC_TIMEOUT" docker exec "$WEB_CONTAINER" printenv OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE)}"
walk_out="${ROOT}/shared/ui-walk/${NEW}"
mkdir -p "$walk_out"
set +e
timeout "$WALK_TIMEOUT" docker run --rm --env-file "$WALK_ENV" \
  -e OPEN_SCIENCE_WALK_OUT=/walk-out -e OPEN_SCIENCE_WALK_USER= -e OPEN_SCIENCE_WALK_PASSWORD_FILE= \
  -e OPEN_SCIENCE_WALK_CHROMIUM=/usr/bin/chromium -e OPEN_SCIENCE_WALK_ONLY= \
  -e "OPEN_SCIENCE_WALK_EXPECTED_RELEASE_ID=${EXPECTED_RELEASE_ID}" \
  -v "${walk_out}:/walk-out" \
  -v "${ROOT}/current/OpenScience/scripts/ops/ui-walk.mjs:/walk/ui-walk.mjs:ro" \
  -v "${ROOT}/current/OpenScience/scripts/ops/throwaway-account.mjs:/walk/throwaway-account.mjs:ro" \
  -v "${ROOT}/current/OpenScience/scripts/ops/connectRetry.mjs:/walk/connectRetry.mjs:ro" \
  --entrypoint sh "$walk_image" -c \
  'OPEN_SCIENCE_PLAYWRIGHT_CORE="$(python -c "import os, playwright; print(os.path.join(os.path.dirname(playwright.__file__), \"driver\", \"package\"))")" exec node /walk/ui-walk.mjs'
walked=$?
set -e
case "$walked" in
  0) echo "=== UI walk passed; report in ${walk_out} ===" ;;
  1) echo "=== RELEASE ${EXPECTED_RELEASE_ID} IS LIVE, BUT THE UI WALK FAILED: the FAIL lines above name each page; report and screenshots in ${walk_out} ==="; finish 1 ;;
  *) echo "=== RELEASE ${EXPECTED_RELEASE_ID} IS LIVE, BUT THE UI WALK COULD NOT RUN (exit ${walked}); nothing was judged ==="; finish 1 ;;
esac
finish 0
