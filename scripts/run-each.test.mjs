import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'run-each.mjs');

// Runs the script with each command as one argument, as the checks do, and returns its result.
function runEach(...commands) {
  return spawnSync(process.execPath, [script, ...commands], { encoding: 'utf8' });
}

test('exits 0 when every command passes', () => {
  assert.equal(runEach('echo one', 'true').status, 0);
});

test('runs every command after a failing one, and names the failed one', () => {
  const result = runEach('echo first', 'echo failing && exit 2', 'echo third');
  assert.match(result.stdout, /^third$/m);
  assert.match(result.stderr, /^failed: echo failing && exit 2$/m);
});

test('exits with the status of the first failed command', () => {
  assert.equal(runEach('exit 3', 'exit 4').status, 3);
});

test('exits 137 when a later command ends with 137', () => {
  assert.equal(runEach('exit 1', 'exit 137').status, 137);
});

test('exits 137 when a later command is killed with SIGKILL', () => {
  assert.equal(runEach('exit 1', 'kill -9 $$').status, 137);
});

test('exits 128 plus the signal number when the first failure is a signal', () => {
  assert.equal(runEach('kill -15 $$').status, 143);
});

// Runs the script the way the checks do, with its output and its error in one stream, as the server keeps them.
function runEachCombined(...commands) {
  return spawnSync('/bin/sh', ['-c', 'exec "$0" "$@" 2>&1', process.execPath, script, ...commands], {
    encoding: 'utf8',
  });
}

test('keeps the error of a failing command in the last 80 lines and 6000 characters, after a long passing one', () => {
  const result = runEachCombined('echo broke >&2 && exit 2', 'seq 1 300');
  const lines = result.stdout.trimEnd().split('\n');
  assert.equal(result.status, 2);
  assert.ok(lines.slice(-80).join('\n').slice(-6000).split('\n').includes('broke'));
  assert.equal(lines.at(-1), 'failed: echo broke >&2 && exit 2');
});

test('states how many lines of a failing command are left out, and that the whole output is above', () => {
  const result = runEachCombined('seq 1 300; exit 3');
  assert.equal(result.status, 3);
  assert.match(result.stdout, /lines left out; the whole output is above/);
  assert.ok(result.stdout.trimEnd().split('\n').includes('300'));
});

test('says when the last line of a failing command is cut to fit the report', () => {
  const result = runEachCombined('head -c 7000 /dev/zero | tr "\\0" x; exit 2');
  assert.equal(result.status, 2);
  assert.match(result.stdout, /the last line is cut to its last \d+ characters/);
  assert.equal(result.stdout.trimEnd().split('\n').at(-1), 'failed: head -c 7000 /dev/zero | tr "\\0" x; exit 2');
});
