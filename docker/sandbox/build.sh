#!/bin/sh
# Builds the agent images. A plain run gets the newest CLI: each Dockerfile downloads its version document again
# and rebuilds the install only when it changed. Use --fresh to also pull the base image and the CA certificates
# again, which rebuilds every layer. A CLAUDE_VERSION, CODEX_VERSION or CURSOR_VERSION in the env holds that CLI at a version.
# Then come the egress proxy, the only way out of a sandbox, the renderer, and last the service tools that fill the volumes of a project's services.
set -eu
dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
fresh=""
case "${1:-}" in
  "") ;;
  --fresh) fresh="--pull --no-cache" ;;
  *) echo "usage: $0 [--fresh]" >&2; exit 1 ;;
esac
# Image labels. A CLAUDE_VERSION, CODEX_VERSION or CURSOR_VERSION in the env holds that CLI at a version; empty means the newest.
revision="${REVISION:-$(git -C "$dir" rev-parse HEAD 2>/dev/null || echo unknown)}"
labels="--build-arg REVISION=$revision --build-arg VERSION=${VERSION:-dev} --build-arg SOURCE_URL=${SOURCE_URL:-unknown}"
for runtime in cursor claude codex; do
  upper=$(echo "$runtime" | tr '[:lower:]' '[:upper:]')
  eval "cli_version=\${${upper}_VERSION:-}"
  version_arg=""
  [ -z "$cli_version" ] || version_arg="--build-arg ${upper}_VERSION=$cli_version"
  # shellcheck disable=SC2086
  docker build $fresh $labels $version_arg -f "$dir/Dockerfile.$runtime" -t "swarmloop-agent-$runtime" "$dir"
done
# shellcheck disable=SC2086
docker build $fresh $labels -t swarmloop-egress "$dir/../egress"
# shellcheck disable=SC2086
docker build $fresh $labels -t swarmloop-renderer "$dir/../renderer"
# shellcheck disable=SC2086
docker build $fresh $labels -t swarmloop-service-tools "$dir/../service-tools"
