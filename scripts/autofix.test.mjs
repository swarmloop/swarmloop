import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const scripts = ['autofix.sh', 'changed-files.sh'];

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function commit(cwd, message) {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
}

function writeFile(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function changeAndCommit(root, changes) {
  for (const [rel, text] of Object.entries(changes)) {
    writeFile(root, rel, text);
  }
  commit(root, 'change');
}

// Creates a repository holding copies of the scripts and a base commit, then checks out a branch to change files on.
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'autofix-'));
  git(root, 'init', '-q');
  mkdirSync(join(root, 'scripts'));
  for (const script of scripts) {
    copyFileSync(join(scriptsDir, script), join(root, 'scripts', script));
  }
  // The strict lint is not part of the fixer; this script only records a call so that a test can prove there is none.
  writeFile(
    root,
    'scripts/lint-added-lines.mjs',
    [
      "import { appendFileSync } from 'node:fs';",
      "if (process.env.LINT_RECORD) appendFileSync(process.env.LINT_RECORD, process.argv.slice(2).join(' ') + '\\n');",
      '',
    ].join('\n'),
  );
  writeFile(root, 'a.ts', 'export const a = 1;\n');
  commit(root, 'base');
  const base = git(root, 'rev-parse', 'HEAD').trim();
  git(root, 'checkout', '-q', '-b', 'feature');
  return { root, base };
}

// Replaces npx with a stub that records its arguments. A prettier call writes a fixed formatted content to
// REWRITE_FILE, so a second run changes nothing, and exits 2 when FIXER_FAILS is set.
// An eslint call exits 1 when ESLINT_FAILS is set, as eslint does on an error it cannot fix.
function stubNpx() {
  const dir = mkdtempSync(join(tmpdir(), 'npx-stub-'));
  const record = join(dir, 'npx-calls.txt');
  writeFileSync(
    join(dir, 'npx'),
    [
      '#!/usr/bin/env bash',
      `printf '%s\\n' "$*" >> "${record}"`,
      'if [[ "$*" == *prettier* && -n "${REWRITE_FILE:-}" ]]; then',
      `  printf 'formatted\\n' > "$REWRITE_FILE"`,
      'fi',
      'if [[ "$*" == *prettier* && -n "${FIXER_FAILS:-}" ]]; then',
      '  exit 2',
      'fi',
      'if [[ "$*" == *eslint* && -n "${ESLINT_FAILS:-}" ]]; then',
      '  exit 1',
      'fi',
      '',
    ].join('\n'),
  );
  chmodSync(join(dir, 'npx'), 0o755);
  return { path: `${dir}:${process.env.PATH}`, record };
}

function runAutofix(root, base, stub, extraEnv = {}) {
  return spawnSync('bash', [join(root, 'scripts', 'autofix.sh'), base], {
    cwd: root,
    env: { ...process.env, PATH: stub.path, ...extraEnv },
    encoding: 'utf8',
  });
}

test('exits 0 without calling a fixer when no file changed', () => {
  const { root, base } = makeRepo();
  const stub = stubNpx();

  const result = runAutofix(root, base, stub);

  assert.equal(result.status, 0, result.stderr);
  assert.throws(() => readFileSync(stub.record, 'utf8'), { code: 'ENOENT' });
});

test('exits 0 and leaves the changed file fixed after its own fixes', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'a.ts': 'export const a = 2;\n' });
  const stub = stubNpx();

  const result = runAutofix(root, base, stub, { REWRITE_FILE: 'a.ts' });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'formatted\n');
  const npxCalls = readFileSync(stub.record, 'utf8');
  assert.match(npxCalls, /eslint --fix a\.ts/);
  assert.match(npxCalls, /prettier@3 --write --ignore-unknown a\.ts/);
  assert.doesNotMatch(result.stdout, /autofix: apply this diff/);
});

test('fixes an uncommitted change and a new file that is not committed', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'a.ts': 'export const a = 2;\n' });
  writeFile(root, 'a.ts', 'export const a = 3;\n');
  writeFile(root, 'b.ts', 'export const b = 1;\n');
  const stub = stubNpx();

  const result = runAutofix(root, base, stub);

  assert.equal(result.status, 0, result.stderr);
  const npxCalls = readFileSync(stub.record, 'utf8');
  assert.match(npxCalls, /eslint --fix a\.ts b\.ts/);
  assert.match(npxCalls, /prettier@3 --write --ignore-unknown a\.ts b\.ts/);
});

test('a second run exits 0 and changes nothing', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'a.ts': 'export const a = 2;\n' });
  const stub = stubNpx();

  runAutofix(root, base, stub, { REWRITE_FILE: 'a.ts' });
  const afterFirst = readFileSync(join(root, 'a.ts'), 'utf8');
  const second = runAutofix(root, base, stub, { REWRITE_FILE: 'a.ts' });

  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(join(root, 'a.ts'), 'utf8'), afterFirst);
});

test('exits non-zero on an error eslint cannot fix and still runs Prettier', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'a.ts': 'export const a = 2;\n' });
  const stub = stubNpx();

  const result = runAutofix(root, base, stub, { ESLINT_FAILS: '1', REWRITE_FILE: 'a.ts' });

  assert.equal(result.status, 1, result.stderr);
  assert.match(readFileSync(stub.record, 'utf8'), /prettier@3 --write --ignore-unknown a\.ts/);
  assert.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'formatted\n');
});

test('exits with the status of a fixer that fails', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'a.ts': 'export const a = 2;\n' });
  const stub = stubNpx();

  const result = runAutofix(root, base, stub, { FIXER_FAILS: '1' });

  assert.equal(result.status, 2, result.stderr);
});

test('passes no file the change did not touch to a fixer and never calls the strict lint', () => {
  const { root, base } = makeRepo();
  changeAndCommit(root, { 'b.ts': 'export const b = 1;\n' });
  const stub = stubNpx();
  const lintRecord = join(mkdtempSync(join(tmpdir(), 'lint-record-')), 'lint-calls.txt');

  const result = runAutofix(root, base, stub, { REWRITE_FILE: 'b.ts', LINT_RECORD: lintRecord });

  assert.equal(result.status, 0, result.stderr);
  const npxCalls = readFileSync(stub.record, 'utf8');
  assert.doesNotMatch(npxCalls, /a\.ts/);
  assert.match(npxCalls, /eslint --fix b\.ts/);
  assert.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'export const a = 1;\n');
  assert.throws(() => readFileSync(lintRecord, 'utf8'), { code: 'ENOENT' });
});
