import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { REPEATING_TIMER_ALLOWLIST } from '../eslint/eslint.timer-rules.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

async function messages(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return result.messages.filter((message) => message.ruleId === 'repeating-timer/no-repeating-timer');
}

const SET_INTERVAL = 'export const start = (): unknown => setInterval(() => undefined, 1000);\n';
const MARKED_INTERVAL = "export const start = (): unknown => markedInterval('x', () => undefined, 1000);\n";

test('fails a setInterval call in a server file outside the list', async () => {
  const found = await messages('server/src/pipeline/x.ts', SET_INTERVAL);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /only looks at what sends no event/);
});

test('fails a markedInterval call outside the list', async () => {
  assert.equal((await messages('server/src/pipeline/x.ts', MARKED_INTERVAL)).length, 1);
});

test('fails a member call of setInterval', async () => {
  const code = 'export const start = (): unknown => globalThis.setInterval(() => undefined, 1000);\n';
  assert.equal((await messages('server/src/api/x.ts', code)).length, 1);
});

test('allows every file in the list', async () => {
  for (const file of Object.keys(REPEATING_TIMER_ALLOWLIST)) {
    assert.equal((await messages(file, SET_INTERVAL)).length, 0, file);
    assert.equal((await messages(file, MARKED_INTERVAL)).length, 0, file);
  }
});

test('allows a spec and a spec helper', async () => {
  assert.equal((await messages('server/src/pipeline/x.spec.ts', SET_INTERVAL)).length, 0);
  assert.equal((await messages('server/src/testing/x.spec-helpers.ts', SET_INTERVAL)).length, 0);
});

test('allows setTimeout', async () => {
  const code = 'export const start = (): unknown => setTimeout(() => undefined, 1000);\n';
  assert.equal((await messages('server/src/pipeline/x.ts', code)).length, 0);
});
