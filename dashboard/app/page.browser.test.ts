import { expect, type Locator, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../test/renderer.spec-helpers';
import { saveLook } from '../test/state-looks.spec-helpers';
import { gotoAtSize } from '../test/worker-start.spec-helpers';

/** The page's blocks that clip their own content: a box wider inside than out, or a text cut by its box. */
async function clippedBlocks(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main *'))
      .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
      .filter((element) => getComputedStyle(element).display !== 'inline')
      .map((element) => `${element.tagName} ${element.className}: ${element.scrollWidth} > ${element.clientWidth}`),
  );
}

/** Opens the page at a size and waits for the Overview's answer, which the heading is drawn from. */
async function openOverview(page: Page, path: string, size: { width: number; height: number }): Promise<void> {
  const answered = page.waitForResponse((response) => response.url().includes('/swarmloop-api/overview'));
  await gotoAtSize(page, path, size);
  await answered;
  await settledPage(page);
}

/** The heading and the progress card: side by side when the page's own area is wide, stacked and apart when it is narrow. */
async function expectHeadingAndProgress(page: Page, size: { width: number; beside: boolean }): Promise<void> {
  const heading = page.getByRole('region', { name: 'Milestone heading', includeHidden: true });
  const progress = page.getByRole('region', { name: 'Milestone progress', includeHidden: true });
  await expect(heading).toBeVisible();
  await expect(progress).toBeVisible();
  const [headingBox, progressBox] = [await heading.boundingBox(), await progress.boundingBox()];
  expect(headingBox).not.toBeNull();
  expect(progressBox).not.toBeNull();
  if (size.beside) {
    expect(progressBox!.x).toBeGreaterThanOrEqual(headingBox!.x + headingBox!.width - 1);
  } else {
    expect(progressBox!.y).toBeGreaterThanOrEqual(headingBox!.y + headingBox!.height - 1);
  }
  expect(progressBox!.x + progressBox!.width).toBeLessThanOrEqual(size.width);
}

async function expectOverviewFits(page: Page, size: { width: number; beside: boolean }): Promise<void> {
  const title = page.getByRole('heading', { level: 1, includeHidden: true });
  await expect(title).toBeVisible();
  // The fixture API's active milestone of its first backlog.
  await expect(title).toHaveText('Record what the legacy system does');
  await expectHeadingAndProgress(page, size);
  await expect(page.getByRole('heading', { name: /^Working now/, includeHidden: true })).toHaveCount(1);
  expect(await clippedBlocks(page)).toEqual([]);
}

test('the overview heading is the milestone title and nothing is clipped at 1440x900 with the planner open', async ({
  page,
}) => {
  await openOverview(page, '/?planner=', { width: 1440, height: 900 });
  // The open planner is a drawer over the page: the page does not move, so the card stays beside the heading.
  await expectOverviewFits(page, { width: 1440, beside: true });
  await settledPage(page);
});

test('the overview heading is the milestone title, over its progress card, and nothing is clipped at phone width', async ({
  page,
}) => {
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectOverviewFits(page, { width: 390, beside: false });
  await settledPage(page);
});

test('the overview heading sits beside its progress card at 1440x900 and nothing is clipped', async ({ page }) => {
  await openOverview(page, '/', { width: 1440, height: 900 });
  await expectOverviewFits(page, { width: 1440, beside: true });
  await settledPage(page);
});

/** The top edge of a box, in pixels from the top of the window. */
async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.y;
}

/**
 * The browser check shares one store between its tests, so a test that sets or clears the star answer
 * would change another test's answer. Each strip test keeps its own answer in session storage instead.
 */
async function ownStorage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { value: window.sessionStorage });
  });
}

/** The star strip spans the window at its top; the header, the heading and, on a desktop, the left panel start below it. */
async function expectStripOnTop(page: Page, desktop: boolean): Promise<void> {
  const strip = page.getByRole('region', { name: 'Star on GitHub' });
  await expect(strip).toBeVisible();
  const box = await strip.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBe(0);
  expect(box!.y).toBe(0);
  // The page keeps its scrollbar, so the window the strip fills is the width without it.
  expect(box!.width).toBe(await page.evaluate(() => document.documentElement.clientWidth));
  const bottom = box!.height;
  expect(await topOf(page.getByRole('banner'))).toBeGreaterThanOrEqual(bottom);
  expect(
    await topOf(page.getByRole('region', { name: 'Milestone heading', includeHidden: true })),
  ).toBeGreaterThanOrEqual(bottom);
  if (desktop) {
    expect(await topOf(page.getByText('Active runs', { exact: false }).first())).toBeGreaterThanOrEqual(bottom);
  }
}

test('the star strip spans the window above the header at 1440x900, and Not now puts the header back at the top', async ({
  page,
}) => {
  await ownStorage(page);
  await openOverview(page, '/', { width: 1440, height: 900 });
  await expectStripOnTop(page, true);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('region', { name: 'Star on GitHub' })).toBeHidden();
  expect(await topOf(page.getByRole('banner'))).toBe(0);
  await settledPage(page);
});

test('the star strip fits one line at phone width, its link and Not now are 40 px tall, and the link opens a new tab', async ({
  page,
}) => {
  await ownStorage(page);
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectStripOnTop(page, false);
  const strip = page.getByRole('region', { name: 'Star on GitHub' });
  expect(await strip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const link = strip.getByRole('link', { name: 'Star on GitHub' });
  const notNow = page.getByRole('button', { name: 'Not now' });
  await settledPage(page);
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  expect((await notNow.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  const popup = page.waitForEvent('popup');
  await link.click();
  await (await popup).close();
  await expect(strip).toBeHidden();
  await settledPage(page);
});

const FAILING_READINESS = {
  changedAt: '2026-01-01T00:00:00.000Z',
  items: [{ id: 'docker', status: 'fail', line: 'docker is not running', short: 'down', action: 'Start Docker.' }],
};

/** The box of an element once the page has settled, so a measure never reads a layout in motion. */
async function settledBox(
  page: Page,
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  await settledPage(page);
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** Answers the readiness read with one failing item, so the header warns and the Overview shows the panel. */
async function failReadiness(page: Page): Promise<void> {
  await page.route('**/swarmloop-api/readiness', (route) => route.fulfill({ json: FAILING_READINESS }));
}

test('at 900 px with a long backlog name and a setup warning the header stays on one line and shows the backlog', async ({
  page,
}) => {
  await failReadiness(page);
  await openOverview(page, '/?in=inshop-crm-legacy-rewrite', { width: 900, height: 900 });
  const toolbar = page.getByRole('banner').locator('.MuiToolbar-root');
  const height = (await settledBox(page, toolbar)).height;
  expect(height).toBeLessThanOrEqual(72);
  const boxes = [];
  for (const child of await toolbar.locator('> *').all()) {
    const box = await settledBox(page, child);
    if (box.width > 0) boxes.push(box);
  }
  boxes.sort((a, b) => a.x - b.x);
  for (let index = 1; index < boxes.length; index += 1) {
    expect(boxes[index].x).toBeGreaterThanOrEqual(boxes[index - 1].x + boxes[index - 1].width - 1);
  }
  const picker = page.getByRole('banner').getByRole('button', { name: /inshop/ });
  await expect(picker).toBeVisible();
  expect((await settledBox(page, picker)).width).toBeGreaterThanOrEqual(120);
  await settledPage(page);
});

test('the phone header keeps the word swarmloop beside the logo', async ({ page }) => {
  await openOverview(page, '/', { width: 390, height: 844 });
  await settledPage(page);
  await expect(page.getByRole('banner').getByText('swarmloop', { exact: true })).toBeVisible();
});

test('a phone drawer holds all four menu entries in view, each at least 40 px tall', async ({ page }) => {
  await openOverview(page, '/', { width: 390, height: 844 });
  await page
    .getByRole('button', { name: /^Open the list/ })
    .first()
    .click();
  for (const name of ['Overview', 'Runs', 'Backlogs', 'Statistics']) {
    const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });
    await expect(link).toBeInViewport();
    expect((await settledBox(page, link)).height).toBeGreaterThanOrEqual(40);
  }
});

test('the header warning opens the Overview with the readiness panel below the header', async ({ page }) => {
  await failReadiness(page);
  await openOverview(page, '/', { width: 1440, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.getByRole('banner').locator('a[href="/#readiness"]').click();
  const panel = page.getByRole('region', { name: 'Readiness' });
  await expect(panel).toBeInViewport();
  const header = await settledBox(page, page.getByRole('banner'));
  expect((await settledBox(page, panel)).y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  await settledPage(page);
});

const ITEM_IDS = [
  'docker',
  'arch',
  'images',
  'disk',
  'paths',
  'ports',
  'model-credential',
  'code-host-token',
  'backlog-pass',
];
const READY_SHORT: Record<string, string> = {
  arch: 'amd64',
  images: 'built',
  ports: 'free',
  'model-credential': 'set',
};
const WRONG: Record<string, Record<string, string>> = {
  disk: { status: 'warn', line: 'only 4 GB is free', short: '4 GB free', action: 'Free disk space.' },
  'code-host-token': {
    status: 'fail',
    line: 'no token for the code host is set',
    short: 'missing',
    action: 'Add one in Connections.',
    link: '/connections',
  },
};

/** The nine items of the approved setup-problem picture: a Disk warning, a Git token problem and the rest fine. */
const PICTURED_READINESS = {
  changedAt: '2026-01-01T00:00:00.000Z',
  items: ITEM_IDS.map((id) => ({
    id,
    line: `${id} is ready`,
    ...(WRONG[id] ?? { status: 'ok', short: READY_SHORT[id] ?? 'ready', action: 'Nothing to do.' }),
  })),
};

const BLOCKED = { kind: 'blocked', why: 'a setup problem' };

/**
 * Answers the Overview as the server does while a readiness item fails: every scope is blocked, in the read and in the live event.
 * Both are changed without the test process asking the app's server, which it cannot always reach by the page's host name.
 */
async function blockOverview(page: Page): Promise<void> {
  // The read is changed in the page, after the app's server answered: the test process cannot reach that server by the page's host name.
  await page.addInitScript((blocked) => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/swarmloop-api/overview')) return response;
      const answer = (await response.json()) as { scopes: { state: unknown }[] };
      for (const scope of answer.scopes) scope.state = blocked;
      return new Response(JSON.stringify(answer), { status: response.status, headers: response.headers });
    };
  }, BLOCKED);
  // The live event arrives as a socket message: the page reads its data through this getter, so the scopes are blocked there.
  await page.addInitScript((blocked) => {
    const data = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data')!;
    Object.defineProperty(MessageEvent.prototype, 'data', {
      get(this: MessageEvent) {
        const value = data.get!.call(this) as unknown;
        if (typeof value !== 'string' || !value.startsWith('42["overview"')) return value;
        const [name, event] = JSON.parse(value.slice(2)) as [
          string,
          { part?: { view?: { scopes: { state: unknown }[] } } },
        ];
        for (const scope of event.part?.view?.scopes ?? []) scope.state = blocked;
        return `42${JSON.stringify([name, event])}`;
      },
    });
  }, BLOCKED);
}

const LOOK_SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

for (const size of LOOK_SIZES) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`the Overview with a failing setup item, saved as a look at ${size.width}x${size.height} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.route('**/swarmloop-api/readiness', (route) => route.fulfill({ json: PICTURED_READINESS }));
      await blockOverview(page);
      await openOverview(page, '/?in=inshop-crm-legacy-rewrite', size);
      await expect(page.getByRole('region', { name: 'Readiness' })).toBeVisible();
      await expect(page.getByText('Blocked · a setup problem')).toBeVisible();
      await saveLook(page, testInfo, { page: 'overview', state: 'setup-problem', scheme, ...size });
    });

    test(`the Overview with the runs panel open, saved as a look at ${size.width}x${size.height} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openOverview(page, '/?in=inshop-crm-legacy-rewrite', size);
      if (size.width < 900) {
        await page
          .getByRole('button', { name: /^Open the list/ })
          .first()
          .click();
        await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
      }
      await saveLook(page, testInfo, { page: 'overview', state: 'drawer', scheme, ...size });
    });
  }
}
