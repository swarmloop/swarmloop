import type { Browser, BrowserContext, Page, Request } from '@playwright/test';

// Pages of one context open as tabs of one window, and only the tab in front is visible: a tab behind another is hidden, and
// a hidden tab runs no animation frames, so a click that waits for its element to stand still can wait on a frame that
// never comes. So every test works in a window of its own, a popup its first page opens, where its page is the one in front
// whatever the other workers' pages do.
export async function openInWindowOfItsOwn(context: BrowserContext): Promise<Page> {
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

export async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await work();
  return { result, ms: performance.now() - start };
}

/** What a worker's start made ready, and where its time went; the phases are the ones a test's own line carries. */
export interface WorkerReady {
  contextMs: number;
  windowMs: number;
  firstAnswerMs?: number;
  firstApiAnswerMs?: number;
}

/** A request's own time to its last byte, from Playwright's request timing. */
export function answerMs(request: Pick<Request, 'timing'>): number {
  return request.timing().responseEnd;
}

/** A time in whole milliseconds, or 'not seen' for a phase that was not seen; the lines of a worker and of a test use it. */
export function formatMs(value: number | undefined): string {
  return value === undefined ? 'not seen' : `${Math.round(value)} ms`;
}

/**
 * Makes a worker ready before its first test: in a context of its own, a window of its own loads the app up to its
 * first answer of the API, so that the worker's first test waits only for its own page. The context, and with it the
 * window, is closed again, so that no page-less context outlives the start; every test makes its own context. It sets
 * no wait of its own: an app that does not load rejects.
 */
export async function startWorker(
  browser: Pick<Browser, 'newContext'>,
  baseURL: string | undefined,
): Promise<WorkerReady> {
  const { result: context, ms: contextMs } = await timed(() => browser.newContext({ baseURL }));
  try {
    const { result: page, ms: windowMs } = await timed(() => openInWindowOfItsOwn(context));
    const apiAnswer = page.waitForResponse((response) => response.url().includes('/swarmloop-api/'));
    const [document, api] = await Promise.all([page.goto('/'), apiAnswer]);
    await api.finished();
    return {
      contextMs,
      windowMs,
      firstAnswerMs: document ? answerMs(document.request()) : undefined,
      firstApiAnswerMs: answerMs(api.request()),
    };
  } finally {
    await context.close();
  }
}

/** The one line of a worker's start: the phases it waited in before its first test. */
export function workerLine(attachMs: number, ready: WorkerReady): string {
  return (
    `worker ready: attach through the CDP door and relay ${formatMs(attachMs)}, context ${formatMs(ready.contextMs)}, ` +
    `page in its own window ${formatMs(ready.windowMs)}, app's first answer ${formatMs(ready.firstAnswerMs)}, ` +
    `first API answer ${formatMs(ready.firstApiAnswerMs)}`
  );
}
