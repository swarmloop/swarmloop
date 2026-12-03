#!/usr/bin/env bash
set -euo pipefail

# Runs the ESLint fixers and Prettier on the files changed since <base-ref>, then fails with the diff the fixers made, if any.
# Usage: scripts/autofix.sh <base-ref>

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <base-ref>" >&2
  exit 1
fi

base_ref=$1
fixer_status=0

eslint_changed=$(bash "$(dirname "$0")/changed-files.sh" "$base_ref" ts tsx mjs)
prettier_changed=$(bash "$(dirname "$0")/changed-files.sh" "$base_ref" ts tsx js jsx mjs cjs json yml yaml css scss html)

mapfile -t fixable_files < <(printf '%s\n' "$eslint_changed" "$prettier_changed" | sed '/^$/d' | sort -u)

# The fixers are judged by what they change, not by what the worktree holds: the files they may touch are copied
# into a temporary index first, so uncommitted work of the caller is part of the state they start from.
# The snapshot writes its blobs into its own object directory and reads the repository's through an alternate.
# Only snapshot_git sees these variables; the fixers and lint-changed.sh keep the repository's own index.
snapshot_git() {
  GIT_INDEX_FILE="$snapshot_dir/index" GIT_OBJECT_DIRECTORY="$snapshot_dir/objects" \
    GIT_ALTERNATE_OBJECT_DIRECTORIES="$repo_objects" git "$@"
}

if [ "${#fixable_files[@]}" -gt 0 ]; then
  snapshot_dir=$(mktemp -d)
  trap 'rm -rf "$snapshot_dir"' EXIT
  mkdir "$snapshot_dir/objects"
  repo_objects=$(git rev-parse --path-format=absolute --git-path objects)
  snapshot_git add --force -- "${fixable_files[@]}"
fi

# A fixer that fails, for example on a lint error it cannot fix, must not hide the diff of the files it did change.
if [ -n "$eslint_changed" ]; then
  mapfile -t eslint_files <<< "$eslint_changed"
  npx eslint --fix "${eslint_files[@]}" || fixer_status=$?
  bash "$(dirname "$0")/lint-changed.sh" "$base_ref" --fix || fixer_status=$?
fi

if [ -n "$prettier_changed" ]; then
  mapfile -t prettier_files <<< "$prettier_changed"
  npx --yes prettier@3 --write --ignore-unknown "${prettier_files[@]}" || fixer_status=$?
fi

if [ "${#fixable_files[@]}" -gt 0 ] && ! snapshot_git diff --quiet -- "${fixable_files[@]}"; then
  echo "autofix: apply this diff exactly as it is"
  snapshot_git --no-pager diff -- "${fixable_files[@]}"
  exit 1
fi

exit "$fixer_status"
