import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'build-version.sh');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commit(cwd, message) {
  writeFileSync(join(cwd, 'file.txt'), message);
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
}

// A folder inside its own parent, so that a repository above the system temp folder is never found.
function makeFolder() {
  const parent = mkdtempSync(join(tmpdir(), 'build-version-'));
  const root = join(parent, 'clone');
  mkdirSync(root);
  return { parent, root };
}

function makeRepo() {
  const folder = makeFolder();
  git(folder.root, 'init', '-q');
  commit(folder.root, 'first');
  return folder;
}

// Runs the script the way the image build does, with the build args given as env.
function build({ parent, root }, env = {}) {
  const out = join(parent, 'out');
  const base = { ...process.env, GIT_CEILING_DIRECTORIES: parent };
  delete base.VERSION;
  delete base.REVISION;
  execFileSync('sh', [script, root, out], { env: { ...base, ...env } });
  return {
    version: readFileSync(join(out, 'version'), 'utf8'),
    revision: readFileSync(join(out, 'revision'), 'utf8'),
  };
}

test('HEAD at a tag gives the tag without its v, and the short hash as the revision', () => {
  const folder = makeRepo();
  git(folder.root, 'tag', 'v0.4.0');
  const hash = git(folder.root, 'rev-parse', '--short', 'HEAD');
  assert.deepEqual(build(folder), { version: '0.4.0', revision: hash });
});

test('a commit after a tag gives the short hash, not the old tag', () => {
  const folder = makeRepo();
  git(folder.root, 'tag', 'v0.4.0');
  commit(folder.root, 'second');
  const hash = git(folder.root, 'rev-parse', '--short', 'HEAD');
  assert.deepEqual(build(folder), { version: hash, revision: hash });
});

test('a tag without a v is kept as it is', () => {
  const folder = makeRepo();
  git(folder.root, 'tag', 'nightly');
  assert.equal(build(folder).version, 'nightly');
});

test('a given VERSION and REVISION win and git is not read', () => {
  const folder = makeFolder();
  assert.deepEqual(build(folder, { VERSION: '1.2.3', REVISION: 'abc' }), { version: '1.2.3', revision: 'abc' });
});

test('a given VERSION with no REVISION is a release build with no revision', () => {
  const folder = makeRepo();
  assert.deepEqual(build(folder, { VERSION: '0.5.0' }), { version: '0.5.0', revision: '' });
});

test('a folder with no repository gives empty values', () => {
  assert.deepEqual(build(makeFolder()), { version: '', revision: '' });
});
