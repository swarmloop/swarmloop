import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });
const RULE = 'browserSettled/measure-after-settled';
const BROWSER_FILE = 'dashboard/app/x.browser.test.ts';

async function messages(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  assert.equal(result.fatalErrorCount, 0, result.messages[0]?.message);
  return result.messages.filter((message) => message.ruleId === RULE);
}

const IMPORTS =
  "import { settledPage } from '@contract/settled/page';\nimport { test } from '../../test/renderer.spec-helpers';\n";

test('passes a boundingBox or screenshot call after settledPage in the same test', async () => {
  const code = `${IMPORTS}test('measures', async ({ page }) => {
  await page.goto('/runs');
  await settledPage(page);
  await page.locator('main').boundingBox();
  await page.screenshot();
});
`;

  assert.deepEqual(await messages(BROWSER_FILE, code), []);
});

test('fails a boundingBox or screenshot call with no settledPage before it, and names settledPage(page)', async () => {
  const boxes = `${IMPORTS}test('measures', async ({ page }) => {
  await page.goto('/runs');
  await page.locator('main').boundingBox();
});
`;
  const shot = `${IMPORTS}test('shoots', async ({ page }) => {
  await page.screenshot();
});
`;

  const [box] = await messages(BROWSER_FILE, boxes);
  assert.equal((await messages(BROWSER_FILE, shot)).length, 1);
  assert.match(box.message, /settledPage\(page\)/);
});

test('does not count a settledPage in another test', async () => {
  const flat = `${IMPORTS}test('settles', async ({ page }) => {
  await settledPage(page);
});
test('measures', async ({ page }) => {
  await page.locator('main').boundingBox();
});
`;
  const nested = `${IMPORTS}test.describe('page', () => {
  test('settles', async ({ page }) => {
    await settledPage(page);
  });
  test('measures', async ({ page }) => {
    await page.locator('main').boundingBox();
  });
});
`;

  // Only the second test's boundingBox line fails: line 7 in the flat file, line 8 in the nested one.
  assert.deepEqual(
    (await messages(BROWSER_FILE, flat)).map((item) => item.line),
    [7],
  );
  assert.deepEqual(
    (await messages(BROWSER_FILE, nested)).map((item) => item.line),
    [8],
  );
});

test('fails a settledPage written after the call', async () => {
  const code = `${IMPORTS}test('measures early', async ({ page }) => {
  await page.locator('main').boundingBox();
  await settledPage(page);
});
`;

  assert.equal((await messages(BROWSER_FILE, code)).length, 1);
});

test('counts a call in a nested callback for its test, settled or not', async () => {
  const settled = `${IMPORTS}test('measures rows', async ({ page }) => {
  await settledPage(page);
  [1, 2].forEach((index) => {
    void page.locator('li').nth(index).boundingBox();
  });
});
`;
  const unsettled = `${IMPORTS}test('measures rows', async ({ page }) => {
  [1, 2].forEach((index) => {
    void page.locator('li').nth(index).boundingBox();
  });
  await settledPage(page);
});
`;

  assert.deepEqual(await messages(BROWSER_FILE, settled), []);
  assert.equal((await messages(BROWSER_FILE, unsettled)).length, 1);
});

test('treats test.only and test.skip callbacks as tests', async () => {
  const code = `${IMPORTS}test.only('measures', async ({ page }) => {
  await page.locator('main').boundingBox();
});
test.skip('measures too', async ({ page }) => {
  await page.locator('main').boundingBox();
});
`;

  assert.equal((await messages(BROWSER_FILE, code)).length, 2);
});

test('counts settledPage imported under an alias', async () => {
  const code = `import { settledPage as settle } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
test('measures', async ({ page }) => {
  await settle(page);
  await page.locator('main').boundingBox();
});
`;

  assert.deepEqual(await messages(BROWSER_FILE, code), []);
});

test('allows a boundingBox call in a helper outside any test', async () => {
  const code = `${IMPORTS}async function measure(page: any) {
  return page.locator('main').boundingBox();
}
`;

  assert.deepEqual(await messages(BROWSER_FILE, code), []);
});

test('does not check a test file that is not a browser test', async () => {
  const code = `import { test } from 'vitest';
test('measures', async ({ page }) => {
  await page.locator('main').boundingBox();
});
`;

  assert.deepEqual(await messages('dashboard/lib/x.test.ts', code), []);
});
