import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { changedFiles } from './check-worktree.mjs';
import { BATCH_SIZE, lintAddedLines, lintBatches } from './lint-added-lines.mjs';

test('selects modified and new files with spaces, excluding deleted and ignored files', () => {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-worktree-check-'));
  const git = (...args) =>
    execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args]);
  try {
    git('init', '-q');
    writeFileSync(join(root, 'existing.ts'), 'before\n');
    writeFileSync(join(root, 'deleted.ts'), 'before\n');
    writeFileSync(join(root, '.gitignore'), 'ignored.ts\n');
    git('add', '.');
    git('commit', '-qm', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(root, 'committed.ts'), 'feature\n');
    git('add', 'committed.ts');
    git('commit', '-qm', 'feature');
    writeFileSync(join(root, 'existing.ts'), 'after\n');
    writeFileSync(join(root, 'new file.ts'), 'new\n');
    writeFileSync(join(root, 'ignored.ts'), 'ignore\n');
    rmSync(join(root, 'deleted.ts'));
    assert.deepEqual(changedFiles(root).sort(), ['committed.ts', 'existing.ts', 'new file.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A repository whose strict config warns on `var` and errors on `debugger`, with a committed base holding an old warning.
function lintFixture() {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-lint-added-'));
  const git = (...args) =>
    execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args]);
  git('init', '-q');
  mkdirSync(join(root, 'eslint'));
  writeFileSync(
    join(root, 'eslint', 'eslint.strict.config.mjs'),
    "export default [{ files: ['**/*.ts'], rules: { 'no-var': 'warn', 'no-debugger': 'error' } }];\n",
  );
  writeFileSync(join(root, 'old.ts'), 'var old = 1;\nconst keep = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { root, base, git };
}

async function lintMessages(fixture, files) {
  const { kept } = await lintAddedLines({ root: fixture.root, base: fixture.base, files });
  return kept.flatMap((result) =>
    result.messages.map((message) => `${result.filePath.split('/').pop()}:${message.line}`),
  );
}

test('passes an old warning on a line the change did not touch', async () => {
  const fixture = lintFixture();
  try {
    writeFileSync(join(fixture.root, 'old.ts'), 'var old = 1;\nconst keep = 2;\n');
    assert.deepEqual(await lintMessages(fixture, ['old.ts']), []);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('fails a new warning on an added line', async () => {
  const fixture = lintFixture();
  try {
    writeFileSync(join(fixture.root, 'old.ts'), 'var old = 1;\nconst keep = 1;\nvar added = 1;\n');
    assert.deepEqual(await lintMessages(fixture, ['old.ts']), ['old.ts:3']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('fails an error on an untouched line of a changed file', async () => {
  const fixture = lintFixture();
  try {
    writeFileSync(join(fixture.root, 'old.ts'), 'var old = 1;\ndebugger;\n');
    fixture.git('commit', '-qam', 'old error');
    fixture.base = execFileSync('git', ['-C', fixture.root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(join(fixture.root, 'old.ts'), 'var old = 1;\ndebugger;\nconst more = 1;\n');
    assert.deepEqual(await lintMessages(fixture, ['old.ts']), ['old.ts:2']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('fails a warning in a new untracked file', async () => {
  const fixture = lintFixture();
  try {
    writeFileSync(join(fixture.root, 'new.ts'), 'var fresh = 1;\n');
    assert.deepEqual(await lintMessages(fixture, ['new.ts']), ['new.ts:1']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('puts the files of one TypeScript project in one batch and never mixes projects', () => {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-lint-batches-'));
  try {
    for (const folder of ['a', 'b', 'a/sub']) mkdirSync(join(root, folder), { recursive: true });
    for (const folder of ['a', 'b']) writeFileSync(join(root, folder, 'tsconfig.json'), '{}\n');
    const files = ['one.ts', 'a/one.ts', 'b/one.ts', 'a/sub/x.ts', 'two.ts', 'b/two.ts'];
    assert.deepEqual(lintBatches(root, files), [
      ['one.ts', 'two.ts'],
      ['a/one.ts', 'a/sub/x.ts'],
      ['b/one.ts', 'b/two.ts'],
    ]);
    const many = Array.from({ length: BATCH_SIZE + 1 }, (_, index) => `b/file-${index}.ts`);
    assert.deepEqual(lintBatches(root, ['a/one.ts', ...many]), [
      ['a/one.ts'],
      many.slice(0, BATCH_SIZE),
      many.slice(BATCH_SIZE),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('keeps the findings of every batch when it lints more files than one batch', async () => {
  const fixture = lintFixture();
  try {
    const files = Array.from({ length: BATCH_SIZE * 2 + 1 }, (_, index) => `file-${String(index).padStart(2, '0')}.ts`);
    for (const file of files) writeFileSync(join(fixture.root, file), 'const clean = 1;\n');
    writeFileSync(join(fixture.root, files[0]), 'var first = 1;\n');
    writeFileSync(join(fixture.root, files[BATCH_SIZE]), 'const clean = 1;\ndebugger;\n');
    writeFileSync(join(fixture.root, files.at(-1)), 'var last = 1;\n');
    assert.deepEqual(await lintMessages(fixture, files), [
      `${files[0]}:1`,
      `${files[BATCH_SIZE]}:2`,
      `${files.at(-1)}:1`,
    ]);
    const { report } = await lintAddedLines({ root: fixture.root, base: fixture.base, files });
    for (const file of [files[0], files[BATCH_SIZE], files.at(-1)]) assert.ok(report.includes(file), file);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
