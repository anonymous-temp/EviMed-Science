#!/usr/bin/env bash
# Make the delta archive host-delta-release.sh takes, on the developer's box, from a git checkout.
#
#   make-delta-archive.sh <OLD_REV> <OUT_TGZ> [<NEW_REV>]     (NEW_REV defaults to HEAD)
#
# The archive is a gzip tar rooted at `src/`: every file the range <OLD_REV>..<NEW_REV> added or changed under
# OpenScience/ and 项目代码/ at its path from the repository root, and `src/DELETED`, every path the range deleted
# anywhere in the repository (apply-release-deletions.sh says how the host reads it). It is one script, and no longer a
# pair of commands in a comment, because the two halves went wrong separately: the deleted list was filtered to
# `^OpenScience/`, so nothing deleted under 项目代码/ ever reached the host, and git quotes a non-ASCII path (octal
# escapes in double quotes) unless told not to, so the `项目代码` lines were never matched by any filter at all.
#
#   - `-c core.quotePath=false` and NUL-separated lists: a path is what git stores, byte for byte.
#   - `-c tar.umask=0022`: git archives directories 775 and files 664 by default, and the overlay copies those modes onto
#     the release tree; the switch's host-ops preparer then refuses its group-writable source (host_ops_dependency_invalid,
#     2026-10-22).
#   - An empty change list is an error: `git archive` with no path archives the whole tree.
#   - A path that leaves the repository (`..`, absolute) or holds a newline cannot be listed in DELETED and is refused here.
set -euo pipefail
OLD="${1:?old revision}"; OUT="${2:?output .tgz}"; NEW="${3:-HEAD}"
OUT=$(realpath -m -- "$OUT")
cd "$(git rev-parse --show-toplevel)"
git rev-parse --verify --quiet "${OLD}^{commit}" > /dev/null || { echo "make-delta-archive: unknown revision ${OLD}" >&2; exit 1; }
git rev-parse --verify --quiet "${NEW}^{commit}" > /dev/null || { echo "make-delta-archive: unknown revision ${NEW}" >&2; exit 1; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/src"

git -c core.quotePath=false diff -z --name-only --diff-filter=d "${OLD}..${NEW}" -- OpenScience 项目代码 > "$stage/changed.nul"
git -c core.quotePath=false diff -z --name-only --diff-filter=D "${OLD}..${NEW}" > "$stage/deleted.nul"
[ -s "$stage/changed.nul" ] || [ -s "$stage/deleted.nul" ] || { echo "make-delta-archive: ${OLD}..${NEW} changes nothing; no archive made" >&2; exit 1; }

{
  echo '# evimed-delta-deleted v2: paths relative to the repository root'
  while IFS= read -r -d '' path; do
    case "$path" in
      ''|/*|*'\'*|*$'\n'*) echo "make-delta-archive: cannot list '${path}' as deleted" >&2; exit 1 ;;
    esac
    case "/${path}/" in */../*|*/./*) echo "make-delta-archive: cannot list '${path}' as deleted" >&2; exit 1 ;; esac
    printf '%s\n' "$path"
  done < "$stage/deleted.nul"
} > "$stage/src/DELETED"

if [ -s "$stage/changed.nul" ]; then
  # The paths go on the command line (git archive has no pathspec file); a delta too large for it fails loudly here.
  mapfile -d '' -t changed < "$stage/changed.nul"
  git -c tar.umask=0022 archive --format=tar --prefix=src/ "$NEW" -- "${changed[@]}" > "$stage/delta.tar"
else
  # Nothing changed or was added; the archive still carries src/DELETED.
  tar -cf "$stage/delta.tar" -T /dev/null
fi
tar -rf "$stage/delta.tar" --owner=0 --group=0 --mode='u=rw,go=r' -C "$stage" src/DELETED
gzip -n < "$stage/delta.tar" > "$OUT"
echo "delta ${OLD}..${NEW}: $(tr -cd '\0' < "$stage/changed.nul" | wc -c) changed, $(tr -cd '\0' < "$stage/deleted.nul" | wc -c) deleted -> ${OUT}"
