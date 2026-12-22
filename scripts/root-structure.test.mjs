import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rootViolations } from './root-structure.mjs';

const { root: rule } = JSON.parse(readFileSync(new URL('./structure-rules.json', import.meta.url), 'utf8'));

const reported = (entry) => `${entry}: not allowed at the repository root, put it in the folder of its responsibility`;

test('a file at the root that the rule does not allow is reported by its name', () => {
  assert.deepEqual(rootViolations(['README.md', 'notes.txt'], rule), [reported('notes.txt')]);
});

test('a folder at the root that the rule does not allow is reported once, whatever is in it', () => {
  assert.deepEqual(rootViolations(['tmp/a.md', 'tmp/deep/b.md'], rule), [reported('tmp')]);
});

test('an allowed entry passes, with any file in it at any depth', () => {
  assert.deepEqual(
    rootViolations(['README.md', 'docs/images/swarmloop-overview.png', 'eslint/eslint.door-kit.mjs'], rule),
    [],
  );
});

test('every allowed entry names the reason a tool or swarmloop reads it there', () => {
  for (const [entry, reason] of Object.entries(rule.allowed)) {
    assert.ok(reason.trim(), entry);
  }
});
