import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

async function messages(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return result.messages.filter((message) => message.ruleId?.startsWith('boundaries/'));
}

test('fails a file in a folder that is no layer', async () => {
  const found = await messages('server/src/unknown/x.ts', 'export const x = 1;\n');
  assert.deepEqual(
    found.map((message) => message.ruleId),
    ['boundaries/no-unknown-files'],
  );
});

test('fails an import of auth from a layer above it', async () => {
  const found = await messages('server/src/auth/x.ts', "import '../steps/run-rebase';\n");
  assert.deepEqual(
    found.map((message) => message.ruleId),
    ['boundaries/element-types'],
  );
});

test('passes the imports auth and readiness may have', async () => {
  assert.deepEqual(await messages('server/src/auth/x.ts', "import '../history/run-state';\n"), []);
  assert.deepEqual(await messages('server/src/readiness/x.ts', "import '../auth/guard/auth.guard';\n"), []);
});

test('does not call the root entry files and the test code unknown', async () => {
  for (const file of ['server/src/server-close.ts', 'server/src/testing/x.ts', 'server/src/api-main.ts']) {
    assert.deepEqual(await messages(file, 'export const x = 1;\n'), [], file);
  }
});
