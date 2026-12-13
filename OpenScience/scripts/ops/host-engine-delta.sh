#!/usr/bin/env bash
# Rebuild the specialist engine images of one release as deltas of the images
# the services run now, and point the release's .env at them.
#
#   host-engine-delta.sh <RELEASE_DIR> <NEW_SHORT>
#
# Why a delta: an engine release that changes only Python sources (the
# 2026-09-20 usage report every engine now sends) does not need R, the CRAN
# packages and the scientific wheels fetched and compiled again — and with the
# build cache pruned, a full build of the MR engine alone is the longest build
# this host does. Each delta is FROM the running image and COPYs the engine
# directory and the adapter package over the same paths the full Dockerfiles
# write (/agent and /adapter/evimed_specialist_adapter; /app/new_meta for the
# MetaAgent; /mcp for the drug-evidence adapter). Each directory the delta writes is first removed and then copied, never
# copied over: an overlay keeps every file the source no longer has, and the release tree's deletions (项目代码/ included,
# apply-release-deletions.sh) would not reach the image (2026-12-11). What decides whether a delta is admissible is what
# the running image installed, which is its requirements.lock (the pinned set a full build installs,
# compile-engine-locks.sh) when the engine has one:
#   - a lock the release carries and the image holds byte for byte: a changed requirements.txt changes nothing the image
#     contains (engine lanes drop unused packages from requirements.txt without recompiling the lock), so the delta is
#     admissible;
#   - a lock the image does not hold byte for byte is installed over it in the delta: pip moves only the packages whose
#     pinned version differs, from the mirror, so the first release after the locks landed (2026-09-28) did not have to
#     rebuild R and the CRAN packages of the MR engine to adopt a pin. The lock stays in the image, so the next delta
#     compares against it;
#   - an engine without a lock keeps the old rule: a requirements.txt that differs from the running image's is refused
#     by name, that is a full build.
# The script prints which of the three it took for each engine.
#
# Run after host-delta-release.sh has seeded <RELEASE_DIR> (with the engine
# sources in the delta archive) and before host-release-switch.sh; the switch
# recreates the services whose image changed.
set -euo pipefail
REL="${1:?release directory}"; NEW="${2:?new short revision}"
ENVF="${REL}/OpenScience/deploy/web/.env"
COMPOSE="${REL}/OpenScience/deploy/web/docker-compose.yml"
[ -f "$ENVF" ] && [ -f "$COMPOSE" ] || { echo "not a seeded release: ${REL}"; exit 1; }
cd "$REL"
# The generated Dockerfiles go here (and nowhere under /tmp unless asked).
WORK="${EVIMED_BUILD_LOG_DIR:-/tmp}"
mkdir -p "$WORK"
# Every docker call that talks to the daemon has a time-out; a hung daemon or registry stops the delta with a name.
DOCKER_SHORT="${EVIMED_DOCKER_SHORT_TIMEOUT:-120}" DOCKER_BUILD="${EVIMED_DOCKER_BUILD_TIMEOUT:-3600}"

# service | .env variable | compose default | engine directory (or - ) | extra COPY lines
ENGINES=$(cat <<'EOF'
evimed-mr-agent|EVIMED_MR_AGENT_IMAGE|evimed-mr-agent:1.0.0|项目代码/孟德尔随机化|
evimed-bibliometric-agent|EVIMED_BIBLIOMETRIC_AGENT_IMAGE|evimed-bibliometric-agent:1.0.0|项目代码/文献剂量分析|
evimed-research-topic-agent|EVIMED_RESEARCH_TOPIC_AGENT_IMAGE|evimed-research-topic-agent:1.0.0|项目代码/科研选题|
evimed-peer-review-agent|EVIMED_PEER_REVIEW_AGENT_IMAGE|evimed-peer-review-agent:1.0.0|项目代码/论文审稿|
evimed-drug-safety-agent|EVIMED_DRUG_SAFETY_AGENT_IMAGE|evimed-drug-safety-agent:1.0.0|项目代码/药物安全分析agent|
evimed-drug-evidence-adapter|EVIMED_DRUG_EVIDENCE_ADAPTER_IMAGE|evimed-drug-evidence-adapter:1.0.0|-|COPY OpenScience/runtime/mcp/evimed-research /mcp
EOF
)

current_image() { # variable default
  local value
  value=$(sed -n "s/^$1=//p" "$ENVF" | tail -1)
  printf '%s' "${value:-$2}"
}

next_tag() { # image → <repo>:<version>-<NEW>
  local repo="${1%:*}" tag="${1##*:}"
  printf '%s:%s-%s' "$repo" "${tag%%-*}" "$NEW"
}

same_requirements() { # image path-in-image path-in-release: unreadable counts as different (a read gets two tries)
  local tmp status=1 attempt; tmp=$(mktemp)
  for attempt in 1 2; do
    if timeout "$DOCKER_SHORT" docker run --rm --entrypoint cat "$1" "$2" > "$tmp" 2>/dev/null; then
      # The read succeeded: its answer stands. Only a read that failed is tried again.
      if cmp -s "$tmp" "$3"; then status=0; fi
      break
    fi
    [ "$attempt" = 1 ] && sleep 3
  done
  rm -f "$tmp"; return "$status"
}

INPUTS_CASE=""
same_inputs() { # image dir-in-image dir-in-release: is the engine's installed set unchanged, or installable? Sets INPUTS_CASE.
  local image="$1" in_image="$2" in_release="$3"
  if [ -f "$in_release/requirements.lock" ]; then
    if same_requirements "$image" "$in_image/requirements.lock" "$in_release/requirements.lock"; then
      if same_requirements "$image" "$in_image/requirements.txt" "$in_release/requirements.txt"; then
        INPUTS_CASE="requirements.txt and requirements.lock are the image's: nothing to install"
      else
        INPUTS_CASE="requirements.txt differs, requirements.lock is the image's: the lock decides what the image holds, so nothing to install"
      fi
    else
      INPUTS_CASE="requirements.lock differs from the image's: its differences are installed in the delta"
    fi
    return 0
  fi
  if same_requirements "$image" "$in_image/requirements.txt" "$in_release/requirements.txt"; then
    INPUTS_CASE="requirements.txt is the image's (the engine has no requirements.lock)"
    return 0
  fi
  INPUTS_CASE="requirements.txt differs from the running image's and the engine has no requirements.lock"
  return 1
}

lock_differs() { # image dir-in-image dir-in-release: the release carries a lock the image does not hold
  [ -f "$3/requirements.lock" ] || return 1
  ! same_requirements "$1" "$2/requirements.lock" "$3/requirements.lock"
}

PIP_INDEX_URL="${EVIMED_PIP_INDEX_URL:-https://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/pypi/simple}"

# One Dockerfile line removing what the next COPY replaces: the directory is replaced, never overlaid.
replace_dir() { printf 'RUN rm -rf %s\n' "$1"; }
image_has_file() { # image path: the file is in the image (a read gets two tries; unreadable counts as absent)
  local attempt
  for attempt in 1 2; do
    timeout "$DOCKER_SHORT" docker run --rm --entrypoint cat "$1" "$2" > /dev/null 2>&1 && return 0
  done
  return 1
}

set_env() { # variable value
  if grep -q "^$1=" "$ENVF"; then sed -i "s|^$1=.*|$1=$2|" "$ENVF"; else printf '%s=%s\n' "$1" "$2" >> "$ENVF"; fi
}

services_seen=0
while IFS='|' read -r service variable fallback agent extra; do
  [ -n "$service" ] || continue
  services_seen=$((services_seen + 1))
  base=$(current_image "$variable" "$fallback")
  timeout "$DOCKER_SHORT" docker image inspect "$base" > /dev/null || { echo "${service}: running image ${base} is not on this host; refusing"; exit 1; }
  target=$(next_tag "$base")
  # The full builds install from /tmp copies and delete them; the copies that
  # stay are the ones under /agent and /adapter.
  if [ "$agent" != "-" ]; then
    same_inputs "$base" /agent "${agent}" \
      || { echo "${service}: ${agent}/requirements.txt differs from the running image's and the engine has no requirements.lock; build it in full"; exit 1; }
    same_requirements "$base" /adapter/requirements.txt OpenScience/deploy/specialist-adapter/requirements.txt \
      || { echo "${service}: the adapter's requirements differ from the running image's; build it in full"; exit 1; }
  else
    # The drug-evidence adapter installs the adapter's lock itself.
    same_inputs "$base" /adapter OpenScience/deploy/specialist-adapter \
      || { echo "${service}: the adapter's requirements differ from the running image's and it has no requirements.lock; build it in full"; exit 1; }
  fi
  echo "${service}: inputs: ${INPUTS_CASE}"
  agent_lock=0; adapter_lock=0
  if [ "$agent" != "-" ] && lock_differs "$base" /agent "${agent}"; then agent_lock=1; fi
  if [ "$agent" = "-" ] && lock_differs "$base" /adapter OpenScience/deploy/specialist-adapter; then adapter_lock=1; fi
  {
    printf 'FROM %s\n' "$base"
    if [ "$service" = "evimed-mr-agent" ]; then
      # Code-only deltas previously left PLINK absent in an otherwise current
      # MR image. Derive the package pin from the full build's single source.
      mr_plink_version=$(sed -n 's/^ARG MR_PLINK_VERSION=//p' OpenScience/deploy/specialist-adapter/Dockerfile)
      [[ "$mr_plink_version" =~ ^[0-9A-Za-z.+:~_-]+$ ]] || { echo 'invalid MR PLINK package pin' >&2; exit 1; }
      printf 'RUN apt-get update && apt-get install -y --no-install-recommends plink1.9=%s && plink1.9 --version && rm -rf /var/lib/apt/lists/*\n' "$mr_plink_version"
    fi
    if [ "$agent" != "-" ]; then
      replace_dir /agent
      printf 'COPY %s /agent\n' "$agent"
      printf 'COPY 项目代码/evimed_judge.py /agent/evimed_judge.py\n'
    fi
    replace_dir /adapter/evimed_specialist_adapter
    printf 'COPY OpenScience/deploy/specialist-adapter/evimed_specialist_adapter /adapter/evimed_specialist_adapter\n'
    # Re-pin the adapter manifest for the package this delta ships, as the full
    # build does. A stale pin no longer refuses a job (on 2026-09-27 it answered
    # every MR start with audit_adapter_manifest_changed); it shows on /health as
    # adapterManifest "mismatch" and in each job's evidenceNote, and the release
    # audit will not certify a record that carries one.
    if [ "$agent_lock" = 1 ]; then printf 'RUN pip install --index-url %s --no-cache-dir -r /agent/requirements.lock\n' "$PIP_INDEX_URL"; fi
    printf 'COPY OpenScience/deploy/specialist-adapter/Dockerfile OpenScience/deploy/specialist-adapter/Dockerfile.evidence OpenScience/deploy/specialist-adapter/requirements.txt /adapter/\n'
    if [ "$adapter_lock" = 1 ]; then
      printf 'COPY OpenScience/deploy/specialist-adapter/requirements.lock /adapter/requirements.lock\n'
      printf 'RUN pip install --index-url %s --no-cache-dir -r /adapter/requirements.lock\n' "$PIP_INDEX_URL"
    fi
    printf 'RUN rm -f /adapter/adapter-evidence.json && python -m evimed_specialist_adapter.audit_receipt --write-adapter-manifest /adapter/adapter-evidence.json\n'
    if [ -n "$extra" ]; then
      # An extra `COPY <src> <dst>` replaces <dst> the same way.
      [[ "$extra" =~ ^COPY\ [^\ ]+\ (/[^\ ]+)$ ]] && replace_dir "${BASH_REMATCH[1]}"
      printf '%s\n' "$extra"
    fi
    # As the full build ends: byte-compile what the image runs, and refuse an engine directory without its runner.
    if [ "$agent" != "-" ]; then
      printf 'RUN python -m compileall -q /adapter/evimed_specialist_adapter /agent && test -f /agent/evimed_runner.py\n'
    else
      printf 'RUN python -m compileall -q /adapter/evimed_specialist_adapter /mcp\n'
    fi
  } > "${WORK}/engine-delta-${service}.Dockerfile"
  timeout "$DOCKER_BUILD" docker build -q -f "${WORK}/engine-delta-${service}.Dockerfile" -t "$target" . > /dev/null
  set_env "$variable" "$target"
  echo "${service}: ${base} -> ${target} ($(timeout "$DOCKER_SHORT" docker image inspect -f '{{.Id}}' "$target" | cut -c1-19))$([ "$agent_lock$adapter_lock" != 00 ] && echo ' lock installed')"
done <<< "$ENGINES"
# An empty engine table would read as "every engine is current" (no vacuous success).
[ "$services_seen" -gt 0 ] || { echo "the engine table resolved no service; refusing"; exit 1; }

# The 虚拟临床研究 compute engine (项目代码/vcr-engine) is its own image too, and only
# exists on a host that runs the `vcr` profile: skipped where its image is not
# on the host. What a delta replaces is its R sources, its service and its
# tests over /opt/vcr-engine; a changed package lock (the R packages and the R
# version) or requirements file is a full build, refused by name — the R
# library is the expensive layer and the reason the numerics are pinned. The
# build's own self-check runs again, so an R source that disagrees with the
# domain snapshot fails the delta here and not in front of a study.
vcr_base=$(current_image EVIMED_VCR_ENGINE_IMAGE evimed-vcr-engine:1.0.0)
if timeout "$DOCKER_SHORT" docker image inspect "$vcr_base" > /dev/null 2>&1; then
  same_requirements "$vcr_base" /opt/vcr-engine/R/package-lock.json 项目代码/vcr-engine/R/package-lock.json \
    || { echo "evimed-vcr-engine: R/package-lock.json differs from the running image's; build it in full"; exit 1; }
  same_requirements "$vcr_base" /tmp/requirements.txt 项目代码/vcr-engine/requirements.txt \
    || { echo "evimed-vcr-engine: requirements.txt differs from the running image's; build it in full"; exit 1; }
  vcr_target=$(next_tag "$vcr_base")
  {
    printf 'FROM %s\n' "$vcr_base"
    # The engine image ends `USER vcr` (its Dockerfile) and /opt/vcr-engine is root's: the replacement runs as root, and the
    # self-check runs as the user the engine serves as (found by the first delta on the Aliyun host, 2026-12-11).
    printf 'USER root\n'
    replace_dir '/opt/vcr-engine/R /opt/vcr-engine/service /opt/vcr-engine/tests'
    printf 'COPY R/ /opt/vcr-engine/R/\nCOPY service/ /opt/vcr-engine/service/\nCOPY tests/ /opt/vcr-engine/tests/\nCOPY README.md /opt/vcr-engine/\n'
    printf 'USER vcr\n'
    printf 'RUN Rscript -e %s\n' "'.libPaths(c(Sys.getenv(\"R_LIBS_SITE\"), .libPaths())); source(\"/opt/vcr-engine/R/engine.R\"); vcr_engine_load(\"/opt/vcr-engine\"); h <- vcr_engine_health(); if (!isTRUE(h\$ok)) stop(\"engine self-check failed\")'"
  } > "${WORK}/engine-delta-evimed-vcr-engine.Dockerfile"
  timeout "$DOCKER_BUILD" docker build -q -f "${WORK}/engine-delta-evimed-vcr-engine.Dockerfile" -t "$vcr_target" 项目代码/vcr-engine > /dev/null
  set_env EVIMED_VCR_ENGINE_IMAGE "$vcr_target"
  echo "evimed-vcr-engine: ${vcr_base} -> ${vcr_target} ($(timeout "$DOCKER_SHORT" docker image inspect -f '{{.Id}}' "$vcr_target" | cut -c1-19))"
else
  echo "evimed-vcr-engine: ${vcr_base} is not on this host; skipped (the vcr profile is not running here)"
fi

# The MetaAgent is its own image (项目代码/meta, Dockerfile.evimed): only its
# package is replaced.
base=$(current_image EVIMED_META_AGENT_IMAGE evimed-meta-agent:0.9.0)
timeout "$DOCKER_SHORT" docker image inspect "$base" > /dev/null || { echo "evimed-meta-agent: running image ${base} is not on this host; refusing"; exit 1; }
same_inputs "$base" /app 项目代码/meta \
  || { echo "evimed-meta-agent: requirements.txt differs from the running image's and the engine has no requirements.lock; build it in full"; exit 1; }
echo "evimed-meta-agent: inputs: ${INPUTS_CASE}"
target=$(next_tag "$base")
META_DOCKERFILE="${WORK}/engine-delta-evimed-meta-agent.Dockerfile"
{
  printf 'FROM %s\n' "$base"
  replace_dir /app/new_meta
  printf 'COPY 项目代码/meta/new_meta /app/new_meta\nCOPY 项目代码/evimed_judge.py /app/evimed_judge.py\n'
} > "$META_DOCKERFILE"
# 2026-12-13: the full build installs a TrueType CJK face so manuscript PDFs embed Chinese (Dockerfile.evimed,
# fonts-wqy-microhei); a code-only delta FROM an image built before that shipped the new exporter without its font, and
# Chinese fell back to a non-embedded face. Like PLINK for the MR image, the package is installed when the image lacks it.
META_CJK_FONT=/usr/share/fonts/truetype/wqy/wqy-microhei.ttc
if ! image_has_file "$base" "$META_CJK_FONT"; then
  printf 'RUN apt-get update && apt-get install -y --no-install-recommends fonts-wqy-microhei && test -f %s && rm -rf /var/lib/apt/lists/*\n' "$META_CJK_FONT" >> "$META_DOCKERFILE"
  echo "evimed-meta-agent: ${base} lacks ${META_CJK_FONT}; the delta installs fonts-wqy-microhei"
fi
if lock_differs "$base" /app 项目代码/meta; then
  printf 'COPY 项目代码/meta/requirements.lock /app/requirements.lock\nRUN pip install --index-url %s --no-cache-dir -r /app/requirements.lock\n' "$PIP_INDEX_URL" >> "$META_DOCKERFILE"
fi
timeout "$DOCKER_BUILD" docker build -q -f "$META_DOCKERFILE" -t "$target" . > /dev/null
set_env EVIMED_META_AGENT_IMAGE "$target"
echo "evimed-meta-agent: ${base} -> ${target} ($(timeout "$DOCKER_SHORT" docker image inspect -f '{{.Id}}' "$target" | cut -c1-19))"
echo "=== engine images point at ${NEW}; the switch recreates their services ==="
