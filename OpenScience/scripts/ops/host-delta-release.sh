#!/usr/bin/env bash
# Build one release on the serving host as a delta on the live one: seed the
# tree from the live release, overlay the changed files, rewrite the identity,
# build both images (web in full, runtime as the dependency-preserving delta of
# deploy/runtime-dsh/Dockerfile.delta, or in full with EVIMED_RUNTIME_BUILD=full
# when the kernel profile's composition changed), and stop. Putting it in front is a
# separate step, host-release-switch.sh, so the images can be inspected first.
#
#   host-delta-release.sh <OLD_SHORT> <NEW_SHORT> <NEW_FULL_REV> <BUILD_CREATED> <DELTA_TGZ>
#
# The delta archive is made on the developer's box by make-delta-archive.sh <OLD> <DELTA_TGZ>: a gzip tar rooted at
# `src/` holding every file the range added or changed under OpenScience/ and 项目代码/ (at its path from the repository
# root, directories 755 and files 644: `tar.umask=0022`, because git archives 775/664 by default, the overlay copies
# those modes onto the release tree and the switch's host-ops preparer then refuses its group-writable source,
# host_ops_dependency_invalid, 2026-10-22), and `src/DELETED`, every path the range deleted anywhere in the repository.
# BUILD_CREATED is toISOString's form, milliseconds included, or the release manifest refuses it after every image is
# built. `DELETED` exists because an overlay cannot delete: `git archive` refuses a path the range removed, a removed web
# source that lingers in the seeded tree is still compiled by `tsc --noEmit && vite build` (2026-09-17, two dead files),
# and the engine images copy their directories whole (2026-12-11: the list was filtered to `^OpenScience/`, so nothing
# deleted under 项目代码/ ever left the host; apply-release-deletions.sh applies it, refuses a path that leaves the release
# directory, and refuses a list without its version header, which an archive made the old way does not have).
#
# This lived in /tmp on the host until 2026-09-17, which is how three releases
# were cut from a script nobody could read, diff or review.
set -euo pipefail
# A failed step says so in this script's own log (a docker build writes to its
# own file), which is what the operator's wait loop reads.
trap 'echo "ERROR: host-delta-release failed at line $LINENO"' ERR
OLD="$1"; NEW="$2"; REV="$3"; CREATED="$4"; DELTA="$5"
ROOT="${EVIMED_ROOT:-/srv/evimed-science}"
BUILD="${ROOT}/build/${NEW}"
DST="${ROOT}/releases/${NEW}"
ENVF="${DST}/OpenScience/deploy/web/.env"
OPS_OLD="${ROOT}/shared/ops-source-${OLD}"
OPS_NEW="${ROOT}/shared/ops-source-${NEW}"
# Build logs go here (the operator's wait loop reads them); every docker call that can hang has a time-out.
LOGDIR="${EVIMED_BUILD_LOG_DIR:-/tmp}"
DOCKER_SHORT="${EVIMED_DOCKER_SHORT_TIMEOUT:-120}" DOCKER_BUILD="${EVIMED_DOCKER_BUILD_TIMEOUT:-14400}"
mkdir -p "$LOGDIR"

[ -d "${ROOT}/releases/${OLD}" ] || { echo "live release ${ROOT}/releases/${OLD} does not exist; refusing"; exit 1; }
[ -d "$DST" ] && { echo "release dir $DST already exists; refusing"; exit 1; }

# An archive that holds nothing is a failure with a name, not a release identical to the live one; checked before anything is seeded.
[ -s "$DELTA" ] && [ "$(tar -tzf "$DELTA" | grep -c .)" -gt 0 ] || { echo "the delta archive ${DELTA} is missing or holds no files; refusing"; exit 1; }

echo "=== seed from the live release ==="
# As root and with cp -a: a copy made as another user drops the 0600 receipt,
# and compose then creates a directory where the file should be.
cp -a "${ROOT}/releases/${OLD}" "$DST"
mkdir -p "$BUILD" && tar -xzf "$DELTA" -C "$BUILD"
# A live release cut by hand may link into another release's directory (8cf7 -> 7e069, 2026-12-10). The overlay below would
# write through such a link into the previous release, and retention would prune the target: replace each by a copy first
# (release-tree-links.mjs; the delta's own copy when it carries one, else the seeded tree's).
for links_tool in "$BUILD/src/OpenScience/scripts/ops/release-tree-links.mjs" "$DST/OpenScience/scripts/ops/release-tree-links.mjs"; do
  [ -f "$links_tool" ] && break
  links_tool=""
done
[ -n "$links_tool" ] || { echo "no release-tree-links.mjs in the delta archive or the seeded tree; refusing"; exit 1; }
node "$links_tool" materialize "$DST" --allow "${ROOT}/shared"
# The private GEO method pack is not in git, so no DELETED line can remove a
# file a newer pack dropped: when the archive carries the pack, it replaces the
# seeded copy whole rather than overlaying it.
if [ -d "$BUILD/src/OpenScience/runtime/skills/geo-private/skills" ]; then
  rm -rf "$DST/OpenScience/runtime/skills/geo-private"
fi
cp -a "$BUILD/src/OpenScience/." "$DST/OpenScience/"
# The specialist engines' sources live beside OpenScience (项目代码/), in the
# same build context their images are built from; a release that changed one
# carries it under src/项目代码 (host-engine-delta.sh rebuilds those images).
if [ -d "$BUILD/src/项目代码" ]; then cp -a "$BUILD/src/项目代码/." "$DST/项目代码/"; fi
# Every deleted path of the repository, applied to the seeded tree before any image is built. An archive without the list
# is refused rather than read as "nothing was deleted": that reading is what left deleted engine files in the images.
[ -f "$BUILD/src/DELETED" ] || { echo "the delta archive has no src/DELETED; make it with make-delta-archive.sh (an empty list is still a list); refusing"; exit 1; }
bash "$DST/OpenScience/scripts/ops/apply-release-deletions.sh" "$DST" "$BUILD/src/DELETED"
# The host-ops dependency link, so a release tree is born prepared (B1-2c); the switch prepares it again, idempotently.
node "$DST/OpenScience/scripts/ops/prepare-host-ops-dependencies.mjs" --source-root "$DST/OpenScience"

echo "=== identity ==="
# The runtime image is tagged `<kernel and uv pins>-<release>`. The pins are
# read off the live release's own image name rather than written here: a delta
# keeps the base's pins by definition, and a second copy of a pin is one more
# place an upgrade misses (deps-version.json is the only place it is written).
OLD_RUNTIME_IMAGE=$(sed -n 's/^OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE=//p' "$ENVF")
case "$OLD_RUNTIME_IMAGE" in
  open-science-runtime:*-"${OLD}") RUNTIME_TAG_PREFIX="${OLD_RUNTIME_IMAGE#open-science-runtime:}"; RUNTIME_TAG_PREFIX="${RUNTIME_TAG_PREFIX%-"${OLD}"}" ;;
  *) echo "the live release's runtime image '${OLD_RUNTIME_IMAGE}' is not tagged for ${OLD}; refusing"; exit 1 ;;
esac
# The pins of the source being released, off its own runtime Dockerfile (whose
# ARGs a test holds equal to deps-version.json). A release that moves the kernel
# (as on 2026-09-28) must not inherit the live image's
# prefix or the live .env's OPEN_SCIENCE_DSH_VERSION: the control plane prefers
# that variable over the release manifest, and readiness refuses the pair when
# they disagree. A delta keeps the base's kernel by definition, so a moved pin
# is a full build or nothing.
SRC_DOCKERFILE="$DST/OpenScience/deploy/runtime-dsh/Dockerfile"
NEW_DSH=$(sed -n 's/^ARG DSH_VERSION=//p' "$SRC_DOCKERFILE")
NEW_CORDIS=$(sed -n 's/^ARG DSH_CORDIS_VERSION=//p' "$SRC_DOCKERFILE")
NEW_UV=$(sed -n 's/^ARG UV_VERSION=//p' "$SRC_DOCKERFILE")
[ -n "$NEW_DSH" ] && [ -n "$NEW_CORDIS" ] && [ -n "$NEW_UV" ] || { echo "cannot read the kernel pins from ${SRC_DOCKERFILE}; refusing"; exit 1; }
NEW_TAG_PREFIX="dsh-${NEW_DSH}-uv-${NEW_UV}"
if [ "$NEW_TAG_PREFIX" != "$RUNTIME_TAG_PREFIX" ]; then
  [ "${EVIMED_RUNTIME_BUILD:-delta}" = "full" ] || { echo "the source pins ${NEW_TAG_PREFIX} and the live image ${RUNTIME_TAG_PREFIX}: a pin move is a full runtime build (EVIMED_RUNTIME_BUILD=full); refusing"; exit 1; }
  echo "pin move: ${RUNTIME_TAG_PREFIX} -> ${NEW_TAG_PREFIX}"
  RUNTIME_TAG_PREFIX="$NEW_TAG_PREFIX"
fi
cp -a "$ENVF" "${ROOT}/shared/env-backup-.env.$(date -u +%Y%m%dT%H%M%SZ)"
sed -i \
  -e "s|^OPEN_SCIENCE_RELEASE_ID=.*|OPEN_SCIENCE_RELEASE_ID=evimed-${NEW}-1|" \
  -e "s|^OPEN_SCIENCE_SOURCE_REVISION=.*|OPEN_SCIENCE_SOURCE_REVISION=${REV}|" \
  -e "s|^OPEN_SCIENCE_BUILD_CREATED=.*|OPEN_SCIENCE_BUILD_CREATED=${CREATED}|" \
  -e "s|^OPEN_SCIENCE_WEB_CONTAINER_IMAGE=.*|OPEN_SCIENCE_WEB_CONTAINER_IMAGE=open-science-web:${NEW}|" \
  -e "s|^OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE=.*|OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE=open-science-runtime:${RUNTIME_TAG_PREFIX}-${NEW}|" \
  -e "s|^OPEN_SCIENCE_DSH_VERSION=.*|OPEN_SCIENCE_DSH_VERSION=${NEW_DSH}|" \
  -e "s|^OPEN_SCIENCE_DSH_CORDIS_VERSION=.*|OPEN_SCIENCE_DSH_CORDIS_VERSION=${NEW_CORDIS}|" \
  -e "s|releases/${OLD}/|releases/${NEW}/|g" \
  "$ENVF"
cp -a "$OPS_OLD" "$OPS_NEW"
sed -i "s|releases/${OLD}/|releases/${NEW}/|g" "$OPS_NEW/compose.builtin.override.yml"
# The host's own override (compose.host.override.yml, composed last by the switch) names release paths the same way.
if [ -f "$OPS_NEW/compose.host.override.yml" ]; then sed -i "s|releases/${OLD}/|releases/${NEW}/|g" "$OPS_NEW/compose.host.override.yml"; fi
echo "stale ${OLD} references in .env: $(grep -c "${OLD}" "$ENVF" || true)"
grep -E "^OPEN_SCIENCE_(RELEASE_ID|SOURCE_REVISION|BUILD_CREATED|DSH_VERSION|DSH_CORDIS_VERSION|RUNTIME_CONTAINER_IMAGE)=" "$ENVF"

echo "=== build ==="
cd "$DST/OpenScience"
# Mirrors: one host name decides every default (EVIMED_MIRROR_HOST, mirrors.aliyun.com: this host is on Alibaba Cloud
# since 2026-12-10, and a mirror on the host's own cloud is the one that answers). Until then the host was on Tencent
# Cloud and the default was its mirror, because on 2026-09-21 two `apk add` steps sat nine minutes on one Aliyun CDN
# connection that sent nothing. Each EVIMED_*_MIRROR / EVIMED_PIP_INDEX_URL still overrides one fetch alone.
timeout "$DOCKER_BUILD" docker build -f deploy/web/Dockerfile \
  --build-arg NODE_BASE_IMAGE="${EVIMED_NODE_BASE_IMAGE:-docker.m.daocloud.io/library/node:22.22.0-alpine}" \
  --build-arg NPM_REGISTRY="${EVIMED_NPM_REGISTRY:-https://registry.npmmirror.com}" \
  --build-arg APK_MIRROR="${EVIMED_APK_MIRROR:-http://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/alpine}" \
  --build-arg APP_VERSION="${EVIMED_APP_VERSION:-0.1.3}" \
  --build-arg RELEASE_ID="evimed-${NEW}-1" --build-arg SOURCE_REVISION="${REV}" --build-arg BUILD_CREATED="${CREATED}" \
  -t "open-science-web:${NEW}" . > "${LOGDIR}/build-web-${NEW}.log" 2>&1
echo "web built"
# Optional aggregate replay is its own image; it does not replace the VCR engine.
RESULT_REPLAY=$(node --env-file="$ENVF" --input-type=module -e '
  const { resultReplayDeployment } = await import(process.argv[1]);
  process.stdout.write(resultReplayDeployment(process.env) ? "enabled" : "disabled");
' "$DST/OpenScience/scripts/ops/result-replay-deployment.mjs")
if [ "$RESULT_REPLAY" = enabled ]; then
  timeout "$DOCKER_BUILD" docker build -f deploy/specialist-adapter/Dockerfile.result-replay \
    --build-arg PYTHON_BASE_IMAGE="${EVIMED_PYTHON_BASE_IMAGE:-docker.m.daocloud.io/library/python:3.11-slim-bookworm}" \
    --build-arg PIP_INDEX_URL="${EVIMED_PIP_INDEX_URL:-https://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/pypi/simple}" \
    --build-arg RELEASE_ID="evimed-${NEW}-1" --build-arg SOURCE_REVISION="${REV}" --build-arg BUILD_CREATED="${CREATED}" \
    -t "evimed-result-replay:${NEW}" .. > "${LOGDIR}/build-result-replay-${NEW}.log" 2>&1
  sed -i -e "s|^OPEN_SCIENCE_RESULT_REPLAY_IMAGE=.*|OPEN_SCIENCE_RESULT_REPLAY_IMAGE=evimed-result-replay:${NEW}|" \
    -e '/^OPEN_SCIENCE_RESULT_REPLAY_IMAGE_ID=/d' "$ENVF"
  echo "result replay built; manifest generation must inspect the new image ID"
fi
if [ "${EVIMED_RUNTIME_BUILD:-delta}" = "full" ]; then
  # A release that changes what the kernel profile is made of — a community
  # bundle added (dsh-annotation and dsh-mermaid, 2026-09-20), a dependency, the
  # install steps themselves — cannot be a delta: the delta re-dumps the
  # composition and refuses any difference from the committed baseline, by
  # design. The full build fetches everything again, so every fetch goes to a
  # mirror this host can reach (the direct routes stall for hours).
  timeout "$DOCKER_BUILD" docker build -f deploy/runtime-dsh/Dockerfile \
    --build-arg APT_MIRROR="${EVIMED_APT_MIRROR:-http://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/debian}" \
    --build-arg DEBIAN_SECURITY_MIRROR="${EVIMED_DEBIAN_SECURITY_MIRROR:-http://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/debian-security}" \
    --build-arg NODE_DIST_BASE="${EVIMED_NODE_DIST_BASE:-https://cdn.npmmirror.com/binaries/node}" \
    --build-arg NPM_REGISTRY="${EVIMED_NPM_REGISTRY:-https://registry.npmmirror.com}" \
    --build-arg GITHUB_DOWNLOAD_PREFIX="${EVIMED_GITHUB_DOWNLOAD_PREFIX:-https://ghfast.top/}" \
    --build-arg PIP_INDEX_URL="${EVIMED_PIP_INDEX_URL:-https://${EVIMED_MIRROR_HOST:-mirrors.aliyun.com}/pypi/simple}" \
    --build-arg RELEASE_ID="evimed-${NEW}-1" --build-arg SOURCE_REVISION="${REV}" --build-arg BUILD_CREATED="${CREATED}" \
    -t "open-science-runtime:${RUNTIME_TAG_PREFIX}-${NEW}" . > "${LOGDIR}/build-runtime-${NEW}.log" 2>&1
else
  # A delta stacks about twenty layers on the live image, so the chain only
  # grows; at 422 layers the delta's first COPY failed with `mount options is too
  # long` (2026-09-19). Past 300 the base is flattened into one layer first, with
  # the same files and configuration (host-flatten-runtime-image.sh).
  BASE_IMAGE="open-science-runtime:${RUNTIME_TAG_PREFIX}-${OLD}"
  if [ "$(timeout "$DOCKER_SHORT" docker image inspect -f '{{len .RootFS.Layers}}' "$BASE_IMAGE")" -gt 300 ]; then
    bash "$DST/OpenScience/scripts/ops/host-flatten-runtime-image.sh" "$BASE_IMAGE" "${BASE_IMAGE}-flat"
    BASE_IMAGE="${BASE_IMAGE}-flat"
  fi
  timeout "$DOCKER_BUILD" docker build -f deploy/runtime-dsh/Dockerfile.delta \
    --build-arg RUNTIME_BASE_IMAGE="$BASE_IMAGE" \
    --build-arg RELEASE_ID="evimed-${NEW}-1" --build-arg SOURCE_REVISION="${REV}" --build-arg BUILD_CREATED="${CREATED}" \
    -t "open-science-runtime:${RUNTIME_TAG_PREFIX}-${NEW}" . > "${LOGDIR}/build-runtime-${NEW}.log" 2>&1
fi
echo "runtime built; smoke: $(grep -c 'booted with every entry applied' "${LOGDIR}/build-runtime-${NEW}.log")"

for img in "open-science-web:${NEW}" "open-science-runtime:${RUNTIME_TAG_PREFIX}-${NEW}"; do
  timeout "$DOCKER_SHORT" docker image inspect "$img" --format "$img id={{.Id}} created={{index .Config.Labels \"org.opencontainers.image.created\"}} rev={{index .Config.Labels \"org.opencontainers.image.revision\"}}"
done
echo "=== done: generate the manifest for these image ids, copy it to ${DST}/OpenScience/deploy/web/release-manifest.json, then run host-release-switch.sh ${NEW} ==="
