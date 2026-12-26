import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const lines = (file) => readFileSync(join(root, file), 'utf8').split('\n');

// The first sh block after the line `after` of a document.
function shBlockAfter(document, after) {
  const heading = document.indexOf(after);
  assert.notEqual(heading, -1, `${after} is missing`);
  const open = document.findIndex((line, index) => index > heading && line === '```sh');
  assert.notEqual(open, -1, `the sh block after ${after} is missing`);
  const close = document.findIndex((line, index) => index > open && line === '```');
  assert.notEqual(close, -1, `the sh block after ${after} is not closed`);
  return document.slice(open + 1, close).join('\n');
}

const gettingStarted = lines('docs/getting-started.md');
const installCommands = {
  'the install of the getting started page': shBlockAfter(gettingStarted, '## Install'),
  'the install of the README': shBlockAfter(lines('README.md'), '## Quick start'),
};
const updateCommand = shBlockAfter(gettingStarted, '### Update');

// Executable bash fakes, one per command name, in a new folder to put first on PATH.
function fakeCommands(folder, bodies) {
  mkdirSync(folder, { recursive: true });
  for (const [name, body] of Object.entries(bodies)) {
    writeFileSync(join(folder, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  return folder;
}

// Runs `command` with a fake curl, which writes the file its last argument names into the working folder, and a fake docker, which only logs.
// `prepare` gets the base folder and returns the folder the command starts in.
function run(command, prepare) {
  const base = mkdtempSync(join(tmpdir(), 'swarmloop-update-'));
  try {
    const cwd = prepare(base);
    const log = join(base, 'calls.log');
    const bin = fakeCommands(join(base, 'bin'), {
      curl: `name="\${@: -1}"
name="\${name##*/}"
echo "curl $name" >> "$CALL_LOG"
echo "services:" > "$name"`,
      docker: `echo "docker $*" >> "$CALL_LOG"
if [ "$1 $2" = "compose exec" ]; then echo http://127.0.0.1:3921; fi`,
    });
    const result = spawnSync('bash', ['-c', command], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALL_LOG: log },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { result, calls, folderMade: existsSync(join(base, 'swarmloop', 'compose.yml')) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const execCall = 'docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL';
const callsInOrder = ['curl compose.yml', 'docker compose pull', 'docker compose up -d --wait', execCall];

const inReleaseFolder = (withData) => (base) => {
  const release = join(base, 'release');
  mkdirSync(release);
  if (withData) mkdirSync(join(release, 'data'));
  return release;
};

test('the update downloads the latest compose.yml, pulls the images and starts the services', () => {
  const { result, calls } = run(updateCommand, inReleaseFolder(false));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, callsInOrder);
  assert.match(result.stdout, /swarmloop is ready: http:\/\/127\.0\.0\.1:3921/);
});

test('the update runs the same calls in a folder that still has a data folder', () => {
  const { result, calls } = run(updateCommand, inReleaseFolder(true));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, callsInOrder);
});

for (const [name, command] of Object.entries(installCommands)) {
  test(`${name} makes the folder, downloads compose.yml, pulls and then starts`, () => {
    const { result, calls, folderMade } = run(command, (base) => base);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(folderMade, true);
    assert.deepEqual(calls, callsInOrder);
    assert.match(result.stdout, /swarmloop is ready: http:\/\/127\.0\.0\.1:3921/);
  });

  test(`the update is ${name} without its folder creation`, () => {
    assert.equal(command.replace('mkdir swarmloop && cd swarmloop && ', ''), updateCommand);
  });
}
