import { test as base, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';

// The renderer's browser is shared by every worker, and in a swarmloop browser check so is its one context, but each
// worker's connection sees only its own pages there, and disposing the context closes only that worker's pages. So a worker
// attaches once and never closes the browser or the context, and a test closes only the page it opened.
//
// Pages of one context open as tabs of one window, and only the tab in front is visible: a tab behind another is hidden, and
// a hidden tab runs no animation frames, so a click that waits for its element to stand still can wait on a frame that
// never comes. So every test works in a window of its own, a popup its first page opens, where its page is the one in front
// whatever the other workers' pages do.
async function openInWindowOfItsOwn(context: BrowserContext): Promise<Page> {
  const opener = await context.newPage();
  const [page] = await Promise.all([
    opener.waitForEvent('popup'),
    opener.evaluate(() => {
      window.open('about:blank', '_blank', 'popup');
    }),
  ]);
  await opener.close();
  return page;
}

// Where a test spends its time before its own steps: each phase is timed here and written as one line, so a slow first test
// of a worker shows which phase it waited in. The attach is a worker's, so only the worker's first test carries it.
interface Phases {
  attachMs?: number;
  contextMs?: number;
  windowMs?: number;
  firstAnswerMs?: number;
  firstApiAnswerMs?: number;
}

/** A worker's one attach through the CDP door and relay, and whether a test has reported its time yet. */
interface Attach {
  browser: Browser;
  ms: number;
  reported: boolean;
}

async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await work();
  return { result, ms: performance.now() - start };
}

/** The request's own time to its last byte, from Playwright's request timing. */
function answerMs(request: Request): number {
  return request.timing().responseEnd;
}

/** Takes the first answer of the page's own document and the first answer to a request of the app's code. */
function watchFirstAnswers(page: Page, phases: Phases): void {
  page.on('requestfinished', (request) => {
    const type = request.resourceType();
    if (type === 'document' && phases.firstAnswerMs === undefined) phases.firstAnswerMs = answerMs(request);
    if ((type === 'fetch' || type === 'xhr') && phases.firstApiAnswerMs === undefined) {
      phases.firstApiAnswerMs = answerMs(request);
    }
  });
}

function phaseLine(title: string, phases: Phases): string {
  const ms = (value: number | undefined): string => (value === undefined ? 'not seen' : `${Math.round(value)} ms`);
  const attach = phases.attachMs === undefined ? '' : `attach through the CDP door and relay ${ms(phases.attachMs)}, `;
  return (
    `phases of ${title}: ${attach}context ${ms(phases.contextMs)}, page in its own window ${ms(phases.windowMs)}, ` +
    `app's first answer ${ms(phases.firstAnswerMs)}, first API answer ${ms(phases.firstApiAnswerMs)}`
  );
}

export const test = base.extend<
  { context: BrowserContext; page: Page; phases: Phases },
  { browser: Browser; attach: Attach }
>({
  attach: [
    async ({ playwright }, use) => {
      const { result, ms } = await timed(() => playwright.chromium.connectOverCDP(process.env.SWARMLOOP_CDP_URL ?? ''));
      await use({ browser: result, ms, reported: false });
    },
    { scope: 'worker' },
  ],
  browser: [
    async ({ attach }, use) => {
      await use(attach.browser);
    },
    { scope: 'worker' },
  ],
  phases: [
    async ({ attach }, use) => {
      await use({ attachMs: attach.reported ? undefined : attach.ms });
      attach.reported = true;
    },
    { scope: 'test' },
  ],
  context: [
    async ({ browser, baseURL, phases }, use) => {
      const { result, ms } = await timed(() => browser.newContext({ baseURL }));
      phases.contextMs = ms;
      await use(result);
    },
    { scope: 'test' },
  ],
  page: [
    async ({ context, phases }, use, testInfo) => {
      const { result: page, ms } = await timed(() => openInWindowOfItsOwn(context));
      phases.windowMs = ms;
      watchFirstAnswers(page, phases);
      await use(page);
      const line = phaseLine(testInfo.title, phases);
      process.stdout.write(`${line}\n`);
      testInfo.annotations.push({ type: 'phases', description: line });
      await page.close();
    },
    { scope: 'test' },
  ],
});
