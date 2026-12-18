import type { BrowserContext, Page, Response } from '@playwright/test';
import { answerMs, timed, type WorkerReady } from './phase-lines.spec-helpers';
import type { WorkerTargets } from './worker-targets.spec-helpers';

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

interface WindowSize {
  width: number;
  height: number;
}

/**
 * Sends the page a size. In a failed check the page reported 390x844 before its `goto` and 1280x720 after it, and kept
 * that until the test ended: a navigation can take the size off the page, and Playwright sends a size only when it
 * differs from the last one it sent, so the same size set again is not sent. So the size goes through a size beside it.
 */
async function sendSize(page: Page, size: WindowSize): Promise<void> {
  await page.setViewportSize({ width: size.width + 1, height: size.height });
  await page.setViewportSize(size);
}

/**
 * Gives the page a size and returns only once the page itself reports it (see sendSize). The wait is on what the page
 * reports (`window.innerWidth` and `innerHeight`), which its layout and media queries follow, under Playwright's own limits.
 */
async function sizeWindow(page: Page, size: WindowSize): Promise<void> {
  await sendSize(page, size);
  await page.waitForFunction(({ width, height }) => window.innerWidth === width && window.innerHeight === height, size);
}

/** When gotoAtSize began to send a page its size before the navigation, and when it was done (unset while it still is). */
const sizingsBeforeNavigation = new WeakMap<Page, { startedAt: number; endedAt?: number }>();

/**
 * The time gotoAtSize spent giving the page its size before it sent the navigation, counted to `now` while that is not
 * done; undefined for a page it never sized.
 */
export function sizingBeforeNavigation(page: Page, now: number): { ms: number; finished: boolean } | undefined {
  const sizing = sizingsBeforeNavigation.get(page);
  if (!sizing) return undefined;
  return { ms: (sizing.endedAt ?? now) - sizing.startedAt, finished: sizing.endedAt !== undefined };
}

/**
 * Opens the url in a page of the given size. The size is sent before the page loads anything and the navigation goes
 * out without waiting for the page's report of it: that wait runs on the page's frames, which a busy machine can hold
 * back past the test's timeout before the navigation is even sent. The browser applies the sent size to the document it
 * loads. Once loaded, the size is sent again and the page's report awaited, because the load can take it off the page
 * (see sendSize). Every test that sets a size opens its page here.
 */
export async function gotoAtSize(page: Page, url: string, size: WindowSize): Promise<void> {
  const sizing: { startedAt: number; endedAt?: number } = { startedAt: performance.now() };
  sizingsBeforeNavigation.set(page, sizing);
  await sendSize(page, size);
  sizing.endedAt = performance.now();
  await page.goto(url);
  await sizeWindow(page, size);
}

// The share of the start's own timer that the app's load leaves free for closing the window and the rest of the start.
const RESERVE_DIVISOR = 5;

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** The app's first document and first API answer, or undefined when the app did not answer within the time given. */
async function loadApp(
  page: Page,
  timeoutMs: number,
): Promise<{ document: Response | null; api: Response } | undefined> {
  const apiAnswer = page.waitForResponse((response) => response.url().includes('/swarmloop-api/'), {
    timeout: timeoutMs,
  });
  try {
    const [document, api] = await Promise.all([page.goto('/', { timeout: timeoutMs }), apiAnswer]);
    await api.finished();
    return { document, api };
  } catch (error) {
    if (isTimeout(error)) return undefined;
    throw error;
  }
}

/**
 * Makes a worker ready before its first test: in a context of its own, a window of its own loads the app up to its
 * first answer of the API, so that the worker's first test waits only for its own page. It closes its window again, but
 * not its context, which stays with the worker's owner of contexts (the window leaves the app first, for a blank page). The load is a warm-up and not a part of what a test
 * proves: it has the time that is left of the start's own timer (`timerMs`, less a reserve for the rest of the start), and
 * an app that has not answered by then leaves its first load to the first test, so that a busy machine does not fail the
 * whole worker. An app that does not load, with an error of its own, rejects.
 */
export async function startWorker(
  targets: Pick<WorkerTargets, 'newContext'>,
  baseURL: string | undefined,
  timerMs: number,
): Promise<WorkerReady> {
  const began = performance.now();
  const { result: context, ms: contextMs } = await timed(() => targets.newContext({ baseURL }));
  const { result: page, ms: windowMs } = await timed(() => openInWindowOfItsOwn(context));
  // A timeout of 0 would mean no timeout at all, so what is left is never less than one millisecond.
  const loadTimeoutMs = Math.max(timerMs - timerMs / RESERVE_DIVISOR - (performance.now() - began), 1);
  const { result: loaded, ms } = await timed(() => loadApp(page, loadTimeoutMs));
  // The app stops working before its window closes: an answer of a load that is still going on must not reach a page that
  // is gone, which fails the test that runs next with 'Object with guid ... was not bound in the connection'.
  await page.goto('about:blank');
  await page.close();
  return {
    contextMs,
    windowMs,
    loadMs: loaded ? ms : undefined,
    firstAnswerMs: loaded?.document ? answerMs(loaded.document.request()) : undefined,
    firstApiAnswerMs: loaded ? answerMs(loaded.api.request()) : undefined,
  };
}
