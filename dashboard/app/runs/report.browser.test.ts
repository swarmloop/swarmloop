import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { runFlow } from '../../test/fixtures/run-fixtures';
import { test } from '../../test/renderer.spec-helpers';
import { SCHEMES, SIZES } from '../../test/run-page-states.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

const REPORT_FRAME = 'iframe[title="Report of npm run test:browser"]';

test("the report frame reaches neither the dashboard's API nor any address out, and shows its own files", async ({
  page,
}) => {
  const answered: { host: string; policy: string | undefined; url: string }[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      answered.push({ host: url.host, policy: response.headers()['content-security-policy'], url: url.pathname });
    }
  });
  await page.goto('/runs/run-working/reports');
  await settledPage(page);
  const report = page.frameLocator(REPORT_FRAME);

  await expect(report.getByRole('heading', { name: 'Test report' })).toBeVisible();
  await expect(report.locator('#own-picture')).toHaveJSProperty('naturalWidth', 1);
  await expect(report.locator('html')).toHaveAttribute('data-probed', 'yes');
  // The script asked for the dashboard's API, for an address out and for the page around it, and got none of them.
  await expect(report.locator('#probe')).toHaveText('{"api":"blocked","out":"blocked","parent":"blocked"}');
  await settledPage(page);

  const own = new URL(page.url()).host;
  expect([...new Set(answered.map((answer) => answer.host))]).toEqual([own]);
  const index = answered.find((answer) => answer.url.endsWith('/index.html'));
  expect(index?.policy).toContain('sandbox allow-scripts');
  expect(index?.policy).toContain("connect-src 'self'");
});

test('a report reached by a link cannot send its frame to another address', async ({ page }) => {
  await page.goto('/runs/run-working/checks');
  await settledPage(page);
  // The link keeps this document, so the policy that holds the frame is the one this page was loaded with.
  type Refusals = { refused: string[] };
  await page.evaluate(() => {
    const seen = window as unknown as Refusals;
    seen.refused = [];
    document.addEventListener('securitypolicyviolation', (event) => seen.refused.push(event.violatedDirective));
  });
  await page.getByRole('button', { name: 'Show browser' }).click();
  await page.getByRole('link', { name: 'Open report →' }).click();
  const report = page.frameLocator(REPORT_FRAME);
  await expect(report.getByRole('heading', { name: 'Test report' })).toBeVisible();
  await expect(report.locator('html')).toHaveAttribute('data-probed', 'yes');

  // The report sends its own frame to an address out; the page refuses, and no frame is ever at that address.
  await report.locator('#leave').dispatchEvent('click');
  await page.waitForFunction(() => (window as unknown as Refusals).refused.length > 0);
  const refused = await page.evaluate(() => (window as unknown as Refusals).refused);
  expect(refused.every((directive) => directive.startsWith('frame-src'))).toBe(true);
  const urls = page.frames().map((frame) => frame.url());
  expect(urls.filter((url) => url.includes('example.test'))).toEqual([]);
  await settledPage(page);
});

test('the report page offers the archive and the report alone', async ({ page }) => {
  await page.goto('/runs/run-working/reports');
  await settledPage(page);

  await expect(page.getByRole('heading', { name: 'Report', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download archive' })).toHaveAttribute(
    'href',
    '/swarmloop-api/runs/run-working/check-files/4/swarmloop/2/archive',
  );
  await expect(page.getByRole('link', { name: 'Open alone' })).toHaveAttribute(
    'href',
    '/swarmloop-api/files/run-working/images/check-files/4/swarmloop/2/index.html',
  );
  await settledPage(page);
});

test('a part with long keys names its epic and scrolls sideways on neither the run page nor the report page', async ({
  page,
}) => {
  const runKey = `run${'r'.repeat(80)}`;
  const parentKey = `epic${'p'.repeat(80)}`;
  const json = { ...runFlow(runKey), parentKey, backlog: undefined };
  await page.route(new RegExp(`/swarmloop-api/runs/${runKey}(\\?.*)?$`), (route) => route.fulfill({ json }));
  // The fixture API knows only its own runs, so the run's steps, events and files are read from the working run.
  await page.route(new RegExp(`/swarmloop-api/runs/${runKey}/`), (route) =>
    route.continue({ url: route.request().url().replace(runKey, 'run-working') }),
  );
  for (const path of [`/runs/${runKey}`, `/runs/${runKey}/reports`]) {
    await gotoAtSize(page, path, { width: 390, height: 844 });
    await settledPage(page);
    await expect(page.getByRole('link', { name: `Epic · ${parentKey}` })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the checks step names the report under its check, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working/checks', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Show browser' }).click();
      await expect(page.getByText('index.html and 11 more files')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Open report →' })).toHaveAttribute(
        'href',
        '/runs/run-working/reports/4/swarmloop/2',
      );
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'run', state: 'checks-report', scheme, ...size });
    });

    test(`the report page shows the report in its frame, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working/reports', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.frameLocator(REPORT_FRAME).getByRole('heading', { name: 'Test report' })).toBeVisible();
      await settledPage(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await saveLook(page, testInfo, { page: 'run', state: 'report', scheme, ...size });
    });
  }
}
