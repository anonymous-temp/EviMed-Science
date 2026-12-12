#!/usr/bin/env bash
# Remove from a seeded release tree every file the release deleted.
#
#   apply-release-deletions.sh <RELEASE_DIR> <DELETED_FILE>
#
# A delta release is the live release's tree plus the changed files, and an overlay cannot delete: a file the range
# removed stays in the seeded tree and is compiled (a dead web source, 2026-09-17) or copied whole into an engine image
# (every file deleted under 项目代码/ stayed in the engines' images: 2026-12-11, R-DEAD "Step 0"). The list is DELETED in
# the delta archive (make-delta-archive.sh):
#
#   # evimed-delta-deleted v2: paths relative to the repository root
#   OpenScience/apps/web/src/Dead.tsx
#   项目代码/meta/start.py
#
# Paths are relative to the repository root, which is what <RELEASE_DIR> is (it holds OpenScience/ and 项目代码/). The
# first line must be the version header: a list in the older form (relative to OpenScience/, no header) would resolve to
# files that are not there and every stale file would be reported as already gone, which is the silent miss this
# script exists to end. Each line is checked before anything is removed:
#   - not empty, not absolute, no `..` segment, no backslash, no control character;
#   - the parent directory, resolved through every link, lies inside <RELEASE_DIR> (a link inside the tree that points
#     out of it is refused, never followed);
#   - the path names a file or a link, not a directory.
# A refused line stops the run before any file is removed. A file already absent is counted, not an error (the script
# can run again). Directories the removal empties are removed up to the top-level directory of the path, never above.
# The last line says what was done: `deleted N, already absent M`.
set -euo pipefail
REL="${1:?release directory}"; LIST="${2:?deleted-paths file}"
[ -d "$REL" ] || { echo "apply-release-deletions: not a directory: $REL" >&2; exit 1; }
[ -f "$LIST" ] || { echo "apply-release-deletions: no deleted-paths file: $LIST" >&2; exit 1; }
HEADER='# evimed-delta-deleted v2: paths relative to the repository root'
first=""
IFS= read -r first < "$LIST" || true
[ "$first" = "$HEADER" ] || { echo "apply-release-deletions: ${LIST} lacks its first line '${HEADER}'; it was made by an older archive command and its paths cannot be trusted: make the archive again with make-delta-archive.sh" >&2; exit 1; }
REAL=$(readlink -f -- "$REL")

paths=()
line_no=1
while IFS= read -r rel || [ -n "$rel" ]; do
  line_no=$((line_no + 1))
  case "$rel" in
    '') echo "apply-release-deletions: line ${line_no}: empty path; refusing" >&2; exit 1 ;;
    /*) echo "apply-release-deletions: line ${line_no}: absolute path '${rel}'; refusing" >&2; exit 1 ;;
    *'\'*) echo "apply-release-deletions: line ${line_no}: backslash in path '${rel}'; refusing" >&2; exit 1 ;;
  esac
  if [[ "$rel" =~ [[:cntrl:]] ]]; then echo "apply-release-deletions: line ${line_no}: control character in path; refusing" >&2; exit 1; fi
  case "/${rel}/" in */../*|*/./*|*//*) echo "apply-release-deletions: line ${line_no}: '${rel}' leaves or doubles back in the tree; refusing" >&2; exit 1 ;; esac
  parent=$(dirname -- "$REL/$rel")
  if [ -e "$parent" ]; then
    resolved=$(readlink -f -- "$parent")
    case "$resolved/" in "$REAL"/*) ;; *) echo "apply-release-deletions: line ${line_no}: '${rel}' resolves to ${resolved}, outside ${REAL}; refusing" >&2; exit 1 ;; esac
  fi
  if [ -d "$REL/$rel" ] && [ ! -L "$REL/$rel" ]; then echo "apply-release-deletions: line ${line_no}: '${rel}' is a directory, and the list names files; refusing" >&2; exit 1; fi
  paths+=("$rel")
done < <(tail -n +2 "$LIST")

deleted=0; absent=0
for rel in "${paths[@]+"${paths[@]}"}"; do
  if [ -e "$REL/$rel" ] || [ -L "$REL/$rel" ]; then
    rm -f -- "$REL/$rel"
    deleted=$((deleted + 1))
    echo "deleted ${rel}"
    top="${rel%%/*}"
    dir=$(dirname -- "$rel")
    while [ "$dir" != "." ] && [ "$dir" != "$top" ]; do
      rmdir -- "$REL/$dir" 2>/dev/null || break
      dir=$(dirname -- "$dir")
    done
  else
    absent=$((absent + 1))
  fi
  # The post-condition, not the command's exit status, is what the release depends on.
  if [ -e "$REL/$rel" ] || [ -L "$REL/$rel" ]; then echo "apply-release-deletions: ${rel} is still there after its removal" >&2; exit 1; fi
done
echo "deleted ${deleted}, already absent ${absent}"
