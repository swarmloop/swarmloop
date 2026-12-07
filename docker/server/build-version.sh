#!/bin/sh
# Writes the version and the revision the server image reports, as two files in <output folder>.
# Usage: build-version.sh <repository> <output folder>
# A VERSION given by the build (a release or CI build) is written as given, with the REVISION given
# beside it, and git is not read. Otherwise the repository tells: the version is the tag at HEAD
# without its leading v, or else the short commit hash; the revision is the short commit hash.
# A value git cannot give is empty.
set -eu

repo="$1"
out="$2"

if [ -n "${VERSION:-}" ]; then
  version="$VERSION"
  revision="${REVISION:-}"
else
  revision="$(git -c safe.directory='*' -C "$repo" rev-parse --short HEAD 2>/dev/null || true)"
  tag="$(git -c safe.directory='*' -C "$repo" describe --tags --exact-match HEAD 2>/dev/null || true)"
  version="${tag#v}"
  if [ -z "$version" ]; then
    version="$revision"
  fi
fi

mkdir -p "$out"
printf '%s' "$version" >"$out/version"
printf '%s' "$revision" >"$out/revision"
