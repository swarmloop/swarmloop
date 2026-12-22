import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });
const NO_DISABLE = '@eslint-community/eslint-comments/no-restricted-disable';
const NO_AUTOFOCUS = 'jsx-a11y/no-autofocus';
const ARIA_ELEMENTS = 'jsx-a11y/aria-unsupported-elements';
const DASHBOARD_FILE = 'dashboard/components/x.tsx';

async function messages(filePath, code, ruleId) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  assert.equal(result.fatalErrorCount, 0, result.messages[0]?.message);
  return result.messages.filter((message) => message.ruleId === ruleId);
}

test('fails a comment that turns off a jsx-a11y rule, on the next line or in a block', async () => {
  const nextLine = `// eslint-disable-next-line jsx-a11y/alt-text
export const Icon = () => <img src="a.png" alt="" />;
`;
  const block = `/* eslint-disable jsx-a11y/alt-text */
export const Icon = () => <img src="a.png" alt="" />;
`;

  assert.equal((await messages(DASHBOARD_FILE, nextLine, NO_DISABLE)).length, 1);
  assert.equal((await messages(DASHBOARD_FILE, block, NO_DISABLE)).length, 1);
});

test('passes a comment that turns off a rule outside jsx-a11y', async () => {
  const code = `// eslint-disable-next-line react-hooks/exhaustive-deps
export const Empty = () => null;
`;

  assert.deepEqual(await messages(DASHBOARD_FILE, code, NO_DISABLE), []);
});

test('passes autoFocus on a component, which is not a DOM element', async () => {
  const code = `export const Box = () => <Composer autoFocus />;
`;

  assert.deepEqual(await messages(DASHBOARD_FILE, code, NO_AUTOFOCUS), []);
});

test('fails autoFocus on a DOM element', async () => {
  const code = `export const Box = () => <input autoFocus />;
`;

  assert.equal((await messages(DASHBOARD_FILE, code, NO_AUTOFOCUS)).length, 1);
});

test('passes aria-busy on body, and fails it on html, which takes no ARIA attributes', async () => {
  const body = `export const Root = () => <body aria-busy="true" />;
`;
  const html = `export const Root = () => <html aria-busy="true" />;
`;

  assert.deepEqual(await messages('dashboard/app/x.tsx', body, ARIA_ELEMENTS), []);
  assert.equal((await messages('dashboard/app/x.tsx', html, ARIA_ELEMENTS)).length, 1);
});
