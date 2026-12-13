import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { answerMs, formatMs, openInWindowOfItsOwn, startWorker, timed, workerLine } from './worker-start.spec-helpers';

/** The size of a test's window, in CSS pixels. */
export interface WindowSize {
  width: number;
  height: number;
}

// The renderer's browser is shared by every worker, and in a swarmloop browser check so is its one context, but each
// worker's connection sees only its own pages there, and disposing the context closes only that worker's pages. So a worker
// attaches once, loads its app once in a context that it closes again before its first test, and never closes the browser,
// and a test makes its own context and closes only the page it opened. Every test works in a window of its own (see
// openInWindowOfItsOwn).
//
// Outside a swarmloop check a connection's default context holds the pages that the other workers opened, and Playwright
// starts its trace recording on every context of a worker at the start of a test, so a page that another worker closes
// while that start runs fails the test with 'Target page, context or browser has been closed'. An auto worker fixture is
// set up before that start, so the worker's start is the `browser` fixture, which the first test's context asks for after it.
//
// A test that asks for a size gets its window set to it before its page loads anything; the page is never resized
// after it loads.

// Where a test spends its time before its own steps: each phase is timed here and written as one line, so a slow test shows
// which phase it waited in. The worker's start, which the first test of a worker would otherwise carry, has its own line.
interface Phases {
  windowMs?: number;
  firstAnswerMs?: number;
  firstApiAnswerMs?: number;
}

/** A worker's one attach through the CDP door and relay. */
interface Attach {
  browser: Browser;
  ms: number;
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
  return (
    `phases of ${title}: page in its own window ${formatMs(phases.windowMs)}, ` +
    `app's first answer ${formatMs(phases.firstAnswerMs)}, first API answer ${formatMs(phases.firstApiAnswerMs)}`
  );
}

export const test = base.extend<
  { context: BrowserContext; page: Page; windowSize: WindowSize | null },
  { browser: Browser; attach: Attach }
>({
  attach: [
    async ({ playwright }, use) => {
      const { result, ms } = await timed(() => playwright.chromium.connectOverCDP(process.env.SWARMLOOP_CDP_URL ?? ''));
      await use({ browser: result, ms });
    },
    { scope: 'worker' },
  ],
  browser: [
    async ({ attach }, use, workerInfo) => {
      const ready = await startWorker(attach.browser, workerInfo.project.use.baseURL);
      process.stdout.write(`${workerLine(attach.ms, ready)}\n`);
      await use(attach.browser);
    },
    { scope: 'worker' },
  ],
  // A test asks for the size of its window with `test.use({ windowSize })`. Without it every window opens as it always did.
  windowSize: [null, { option: true }],
  context: [
    async ({ browser, baseURL }, use) => {
      await use(await browser.newContext({ baseURL }));
    },
    { scope: 'test' },
  ],
  page: [
    async ({ context, windowSize }, use, testInfo) => {
      const phases: Phases = {};
      const { result: page, ms } = await timed(() => openInWindowOfItsOwn(context));
      if (windowSize) await page.setViewportSize(windowSize);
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
