import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { folderViolations } from './folder-structure.mjs';

const { folders: rule } = JSON.parse(readFileSync(new URL('./structure-rules.json', import.meta.url), 'utf8'));

function filesIn(folder, count, extension = '.ts') {
  return Array.from({ length: count }, (_, index) => `${folder}/file-${index}${extension}`);
}

// A layer folder that parents the folder under test, so only that folder is judged.
const layer = (folder) => filesIn(folder, 3);

test('a folder holds 12 product files and fails on the 13th, naming folder, count and limit', () => {
  assert.deepEqual(folderViolations(filesIn('server/src/pipeline', 12), rule), []);

  assert.deepEqual(folderViolations(filesIn('server/src/pipeline', 13), rule), [
    'server/src/pipeline: 13 product files, at most 12',
  ]);
});

test('a step folder directly under server/src/steps keeps the ceiling of 12', () => {
  assert.deepEqual(folderViolations(filesIn('server/src/steps/plan', 13), rule), [
    'server/src/steps/plan: 13 product files, at most 12',
  ]);
});

test('specs, spec helpers, tests and fixtures are not counted', () => {
  const files = [
    ...filesIn('server/src/pipeline', 12),
    'server/src/pipeline/a.spec.ts',
    'server/src/pipeline/a.spec-helpers.ts',
    'server/src/pipeline/a.test.mjs',
    'server/src/pipeline/git-fixture.ts',
    'server/src/pipeline/fixtures/plan.ts',
  ];

  assert.deepEqual(folderViolations(files, rule), []);
});

test('a grouping subfolder with one product file fails and one with 3 passes', () => {
  assert.deepEqual(
    folderViolations([...layer('server/src/pipeline'), ...filesIn('server/src/pipeline/lonely', 1)], rule),
    ['server/src/pipeline/lonely: 1 product files in the folder, at least 3'],
  );
  assert.deepEqual(
    folderViolations([...layer('server/src/pipeline'), ...filesIn('server/src/pipeline/group', 3)], rule),
    [],
  );
});

test('a one-file route folder under dashboard/app passes, at any depth', () => {
  assert.deepEqual(folderViolations([...layer('dashboard/app'), 'dashboard/app/backlogs/[name]/page.tsx'], rule), []);
  assert.deepEqual(
    folderViolations([...layer('dashboard/app'), 'dashboard/app/runs/[key]/history/page.tsx'], rule),
    [],
  );
});

test('a one-file step folder directly under server/src/steps passes', () => {
  assert.deepEqual(
    folderViolations([...layer('server/src/steps'), 'server/src/steps/branch/branch.step.ts'], rule),
    [],
  );
});

test('a one-file adapter folder directly under server/src/integrations/<kind>/ passes', () => {
  assert.deepEqual(
    folderViolations(
      [
        ...layer('server/src/integrations/requirements-source'),
        'server/src/integrations/requirements-source/direct/source.ts',
      ],
      rule,
    ),
    [],
  );
});

test('a folder below an adapter folder is a grouping folder', () => {
  assert.deepEqual(
    folderViolations(
      [...layer('server/src/integrations/code-host/github'), 'server/src/integrations/code-host/github/api/one.ts'],
      rule,
    ),
    ['server/src/integrations/code-host/github/api: 1 product files in the folder, at least 3'],
  );
});

test('history/migrations holds any number of files', () => {
  assert.deepEqual(folderViolations(filesIn('server/src/history/migrations', 66), rule), []);
});

test('a file name that starts with its folder name and a hyphen fails', () => {
  assert.deepEqual(folderViolations(['server/src/agent/agent-args.ts', ...filesIn('server/src/agent', 2)], rule), [
    'server/src/agent/agent-args.ts: the file name repeats its folder agent',
  ]);
  assert.deepEqual(
    folderViolations(
      [
        'server/src/history/history.module.ts',
        ...filesIn('server/src/history', 2),
        ...layer('server/src/steps'),
        'server/src/steps/implement/implement.step.ts',
      ],
      rule,
    ),
    [],
  );
});

test('a folder named utils fails', () => {
  assert.deepEqual(folderViolations(filesIn('server/src/utils', 3), rule), [
    'server/src/utils: a folder named utils is a grab-bag, name it for its responsibility',
  ]);
});

test('a folder with no product files in its subtree is not checked', () => {
  const files = ['server/src/testing/golden/run.json', 'server/src/misc/x.spec.ts', 'dashboard/public/logo.svg'];

  assert.deepEqual(folderViolations(files, rule), []);
});
