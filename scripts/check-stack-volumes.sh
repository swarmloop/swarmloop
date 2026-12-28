#!/usr/bin/env bash
# Fails when a volume of the stack's fixed names already exists on this Docker host: the closing `docker compose down -v`
# of a smoke script would drop it, so an existing installation must not be here.
set -eu

for volume in swarmloop-data swarmloop-worktrees swarmloop-checkouts swarmloop-postgres swarmloop-database-password; do
  if docker volume inspect "$volume" > /dev/null 2>&1; then
    echo "The volume $volume already exists on this Docker host; the closing docker compose down -v would drop swarmloop-data, swarmloop-worktrees, swarmloop-checkouts, swarmloop-postgres and swarmloop-database-password. Not starting." >&2
    exit 1
  fi
done
