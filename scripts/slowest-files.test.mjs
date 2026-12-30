import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import JestSlowestFiles from './jest-slowest-files.mjs';
import { formatSlowestFiles } from './slowest-files.mjs';

const root = '/repo/server';

/** Runs the Jest reporter over two fake file results, with SPEC_TIMES_FILE set to `specTimesFile` for the run. */
function reportFakeRun(rootDir, specTimesFile) {
  const saved = process.env.SPEC_TIMES_FILE;
  if (specTimesFile === undefined) delete process.env.SPEC_TIMES_FILE;
  else process.env.SPEC_TIMES_FILE = specTimesFile;
  try {
    new JestSlowestFiles({ rootDir }).onRunComplete(null, {
      testResults: [
        { testFilePath: join(rootDir, 'src/b.spec.ts'), perfStats: { start: 0, end: 2500 } },
        { testFilePath: join(rootDir, 'src/a.spec.ts'), perfStats: { start: 100, end: 1100 } },
      ],
    });
  } finally {
    if (saved === undefined) delete process.env.SPEC_TIMES_FILE;
    else process.env.SPEC_TIMES_FILE = saved;
  }
}

test('orders files from the slowest to the fastest', () => {
  const block = formatSlowestFiles(root, [
    { path: '/repo/server/src/a.spec.ts', ms: 1000 },
    { path: '/repo/server/src/b.spec.ts', ms: 3000 },
    { path: '/repo/server/src/c.spec.ts', ms: 2000 },
  ]);
  const paths = block.split('\n').filter((line) => line.includes('.spec.ts'));
  assert.deepEqual(
    paths.map((line) => line.trim().split(/\s+/)[2]),
    ['src/b.spec.ts', 'src/c.spec.ts', 'src/a.spec.ts'],
  );
});

test('keeps only the ten slowest of twelve', () => {
  const files = Array.from({ length: 12 }, (_, i) => ({
    path: `/repo/server/src/f${i}.spec.ts`,
    ms: (i + 1) * 100,
  }));
  const block = formatSlowestFiles(root, files);
  assert.equal(block.split('\n').filter((line) => line.includes('.spec.ts')).length, 10);
  assert.ok(block.includes('src/f11.spec.ts'));
  assert.ok(!block.includes('src/f0.spec.ts'));
  assert.ok(!block.includes('src/f1.spec.ts'));
});

test('shows paths relative to the package and times in seconds', () => {
  const block = formatSlowestFiles(root, [{ path: '/repo/server/src/x/y.spec.ts', ms: 1500 }]);
  assert.ok(block.startsWith('slowest test files\n'));
  assert.match(block, /1\.5 s {2}src\/x\/y\.spec\.ts/);
  assert.ok(!block.includes('/repo/server'));
});

test('prints nothing for an empty run', () => {
  assert.equal(formatSlowestFiles(root, []), '');
});

test("writes every file's seconds, by its path relative to the package folder, to SPEC_TIMES_FILE", () => {
  const folder = mkdtempSync(join(tmpdir(), 'spec-times-'));
  try {
    reportFakeRun(folder, 'spec-times.json');
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'spec-times.json'), 'utf8')), {
      'src/a.spec.ts': 1,
      'src/b.spec.ts': 2.5,
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a table that cannot be written prints its own line on stderr and leaves the run to finish', () => {
  const folder = mkdtempSync(join(tmpdir(), 'spec-times-'));
  const written = [];
  const writeStderr = process.stderr.write;
  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  try {
    assert.doesNotThrow(() => reportFakeRun(folder, 'missing/spec-times.json'));
  } finally {
    process.stderr.write = writeStderr;
    rmSync(folder, { recursive: true, force: true });
  }
  assert.ok(written.some((line) => line.startsWith('spec times: not written (')));
});
