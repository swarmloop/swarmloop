#!/usr/bin/env bash
# Starts the server of compose.yml alone, in an empty directory, and runs the services check inside it: the example's
# services start through the server's own code, as a check starts them, and a project container checks them.
# The caller exports SWARMLOOP_REGISTRY and SWARMLOOP_VERSION of images that are already on this host.
# The postgres image is the one exception: it is a published image, not built from this repository, so the script pulls it.
set -eu

# The closing `docker compose down -v` drops the fixed-name volumes, so an existing installation must not be here.
for volume in swarmloop-data swarmloop-worktrees swarmloop-checkouts swarmloop-postgres swarmloop-database-password; do
  if docker volume inspect "$volume" > /dev/null 2>&1; then
    echo "The volume $volume already exists on this Docker host; the closing docker compose down -v would drop swarmloop-data, swarmloop-worktrees, swarmloop-checkouts, swarmloop-postgres and swarmloop-database-password. Not starting." >&2
    exit 1
  fi
done

repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
cp "$repo/compose.yml" "$work/compose.yml"
cd "$work"
# The egress proxy is started by the server, not by compose: it holds the sandbox network, so it goes first.
trap 'status=$?; docker compose logs || true; docker rm -f -v swarmloop-egress > /dev/null 2>&1 || true; docker compose down -v || status=1; docker network rm swarmloop-sandbox > /dev/null 2>&1 || true; exit "$status"' EXIT
docker compose pull postgres
docker compose up -d --wait --pull never server
docker compose cp "$repo/scripts/services-smoke" server:/tmp/services-smoke
docker compose exec -T server node /tmp/services-smoke/check.cjs
