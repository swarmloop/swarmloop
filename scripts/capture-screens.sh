#!/usr/bin/env bash
# Captures swarmloop's own screens (the pages `.swarmloop.json` names) through the stack's renderer, with the CLI capture
# command, and copies the PNGs to the folder given as the first argument.
# The caller exports SWARMLOOP_REGISTRY and SWARMLOOP_VERSION of images that are already on this host.
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: scripts/capture-screens.sh <folder for the PNGs>" >&2
  exit 1
fi
mkdir -p "$1"
out="$(cd "$1" && pwd)"

# The closing `docker compose down -v` drops the fixed-name volumes, so an existing installation must not be here.
if docker volume inspect swarmloop-worktrees > /dev/null 2>&1; then
  echo "The volume swarmloop-worktrees already exists on this Docker host; the closing docker compose down -v would drop swarmloop-checkouts and swarmloop-worktrees. Not starting." >&2
  exit 1
fi

repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
mkdir -p "$work/home" "$work/stack"
cp "$repo/compose.yml" "$work/stack/compose.yml"

# The serve container has no network but localhost, so the dashboard's packages and a first build come with the checkout.
# The serve command then builds again, which is incremental.
npm ci --prefix "$repo/dashboard"
npm run build --prefix "$repo/dashboard"

cd "$work/stack"
export SWARMLOOP_HOME="$work/home"
trap 'docker compose logs; docker compose down -v' EXIT
docker compose up -d --wait --pull never

# The checkout goes into the checkouts volume, the one place the mount guard accepts, and belongs to the server's user.
checkout=/checkouts/swarmloop
user="$(docker compose exec -T server id -u)"
docker compose exec -T -u root server mkdir -p "$checkout"
tar -C "$repo" --exclude=./node_modules --exclude=./server/node_modules --exclude=./data -cf - . |
  docker compose exec -T -u root server tar -C "$checkout" -xf -
docker compose exec -T -u root server chown -R "$user" "$checkout"

# The command exits 1 with the log of a capture that failed.
docker compose exec -T server node dist/main.js capture "$checkout"
docker compose cp server:/app/data/agent-state/capture-cli/images/checks/1/. "$out"

node - "$out" <<'NODE'
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const folder = process.argv[2];
const SCROLLBAR = 20;
for (const [name, width, height] of [['overview-1440x900.png', 1440, 900], ['overview-390x844.png', 390, 844]]) {
  const bytes = readFileSync(join(folder, name));
  const size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  // The picture is the whole page: as tall as the page, at least the viewport, and as wide as the viewport less the scrollbar of a page taller than it.
  if (size[0] > width || size[0] < width - SCROLLBAR || size[1] < height) {
    console.error(`${name} is ${size.join('x')}, expected ${width - SCROLLBAR}-${width} wide and at least ${height} tall`);
    process.exit(1);
  }
  console.log(`${name}: ${size.join('x')}`);
}
NODE
