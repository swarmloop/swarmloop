import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const docs = readFileSync(join(import.meta.dirname, '..', 'docs', 'getting-started.md'), 'utf8').split('\n');

// The release folder's update command, the first sh block after the line that starts with "From a release folder"
// under the Update heading.
function releaseFolderUpdateCommand() {
  const heading = docs.indexOf('### Update');
  assert.notEqual(heading, -1, 'the Update heading is missing');
  const intro = docs.findIndex((line, index) => index > heading && line.startsWith('From a release folder'));
  assert.notEqual(intro, -1, 'the release folder update text is missing');
  const open = docs.findIndex((line, index) => index > intro && line === '```sh');
  assert.notEqual(open, -1, 'the release folder update command is missing');
  const close = docs.findIndex((line, index) => index > open && line === '```');
  assert.notEqual(close, -1, 'the release folder update command is not closed');
  return docs.slice(open + 1, close).join('\n');
}

// Executable bash fakes, one per command name, in a new folder to put first on PATH.
function fakeCommands(folder, bodies) {
  mkdirSync(folder, { recursive: true });
  for (const [name, body] of Object.entries(bodies)) {
    writeFileSync(join(folder, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  return folder;
}

// curl writes the file its last argument names into the working folder; docker only logs.
// The downloaded move-to-volumes.sh logs the folder it runs in.
function runUpdate({ withData }) {
  const base = mkdtempSync(join(tmpdir(), 'swarmloop-update-'));
  try {
    const release = join(base, 'release');
    mkdirSync(release);
    if (withData) mkdirSync(join(release, 'data'));
    const log = join(base, 'calls.log');
    const bin = fakeCommands(join(base, 'bin'), {
      curl: `name="\${@: -1}"
name="\${name##*/}"
echo "curl $name" >> "$CALL_LOG"
if [ "$name" = move-to-volumes.sh ]; then
  printf '%s\\n' 'echo "move $(pwd)" >> "$CALL_LOG"' > "$name"
else
  echo "services:" > "$name"
fi`,
      docker: `echo "docker $*" >> "$CALL_LOG"
if [ "$1 $2" = "compose exec" ]; then echo http://127.0.0.1:3921; fi`,
    });
    const result = spawnSync('bash', ['-c', releaseFolderUpdateCommand()], {
      cwd: release,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALL_LOG: log },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { result, calls, release: realpathSync(release) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const execCall = 'docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL';

test('the update downloads the latest compose.yml, moves an old data folder and then starts the services', () => {
  const { result, calls, release } = runUpdate({ withData: true });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [
    'curl compose.yml',
    'docker compose pull',
    'curl move-to-volumes.sh',
    'docker compose down',
    `move ${release}`,
    'docker compose up -d --wait',
    execCall,
  ]);
  assert.match(result.stdout, /swarmloop is ready: http:\/\/127\.0\.0\.1:3921/);
});

test('the update of a folder without a data folder downloads compose.yml and starts without a move', () => {
  const { result, calls } = runUpdate({ withData: false });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['curl compose.yml', 'docker compose pull', 'docker compose up -d --wait', execCall]);
});
