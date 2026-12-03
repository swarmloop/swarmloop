#!/usr/bin/env bash
set -euo pipefail

# Prints the files added, copied, modified or renamed since the merge base with <base-ref>, and the new files git does not
# track and does not ignore, keeping only the given extensions.
# Usage: scripts/changed-files.sh <base-ref> <ext>...

if [ "$#" -lt 2 ]; then
  echo "usage: $0 <base-ref> <ext>..." >&2
  exit 1
fi

base_ref=$1
shift

# Each git call has its own substitution, so a failure of one (an unknown base ref) stops the script under set -e.
merge_base=$(git merge-base "$base_ref" HEAD)
diff_files=$(git diff --name-only --diff-filter=ACMR "$merge_base")
new_files=$(git ls-files --others --exclude-standard)
changed=$(printf '%s\n%s\n' "$diff_files" "$new_files")

while IFS= read -r file; do
  for ext in "$@"; do
    case "$file" in
      *."$ext")
        printf '%s\n' "$file"
        break
        ;;
    esac
  done
done <<< "$changed"
