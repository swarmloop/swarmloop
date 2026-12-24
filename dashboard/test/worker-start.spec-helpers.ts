import type { BrowserContext, Page, Response } from '@playwright/test';
import { answerWithin } from '@contract/settled/wait-budget';
import { answerMs, timed, type Stall, type WorkerReady } from './phase-lines.spec-helpers';
import type { WorkerTargets } from './worker-targets.spec-helpers';

// Pages of one context open as tabs of one window, and only the tab in front is visible: a tab behind another is hidden, and
// a hidden tab runs no animation frames, so a click that waits for its element to stand still can wait on a frame that
// never comes. So every test works in a window of its own, a popup its first page opens, where its page is the one in front
// whatever the other workers' pages do. A window that is not in front draws no animation frames either, and Playwright's
// waits poll on those frames, so the popup is brought to the front once its opener is gone.
export async function openInWindowOfItsOwn(context: BrowserContext): Promise<Page> {
  const opener = await context.newPage();
  const [page] = await Promise.all([
    opener.waitForEvent('popup'),
    opener.evaluate(() => {
      window.open('about:blank', '_blank', 'popup');
    }),
  ]);
  await opener.close();
  await page.bringToFront();
  return page;
}

interface WindowSize {
  width: number;
  height: number;
}

/**
 * Sends the page a size, once. In a failed check the page reported 390x844 before its `goto` and 1280x720 after it, and
 * kept that until the test ended: a navigation can take the size off the page, and Playwright sends a size only when it
 * differs from the last one it sent, so the same size set again is not sent. So when the size is the last one sent
 * (`viewportSize`, which Playwright answers without a browser command), it goes through a size beside it; any other size
 * is sent as it is, in one command.
 */
async function sendSize(page: Page, size: WindowSize): Promise<void> {
  const last = page.viewportSize();
  if (last?.width === size.width && last.height === size.height) {
    await page.setViewportSize({ width: size.width + 1, height: size.height });
  }
  await page.setViewportSize(size);
}

const READING_SIZE = "reading the page's size";
const SENDING_SIZE = 'sending the size';
const WAITING_FOR_REPORT = "waiting for the page's report of its size";

/**
 * When gotoAtSize began to size a page again after its load, the stage it is in (reading the page's size, then, only
 * when the load took the size off the page, sending the size until the browser has answered it, then waiting for the
 * page's report of it) and when it was done (unset while it still is).
 */
interface SizingAfterNavigation {
  startedAt: number;
  stage: string;
  endedAt?: number;
}

const sizingsAfterNavigation = new WeakMap<Page, SizingAfterNavigation>();

/**
 * Leaves the page reporting the size, with the commands it needs. It reads the page's own report (`window.innerWidth`
 * and `innerHeight`, which its layout and media queries follow) once: a page that already reports the size is done, and
 * nothing is sent. Only a page whose load took the size off it is sent the size (see sendSize), and then the wait is on
 * what the page reports, under Playwright's own limits. The stage it stands in is kept in `sizing`, for the phase line of
 * a test that runs out of time in it.
 */
async function sizeWindow(page: Page, size: WindowSize, sizing: SizingAfterNavigation): Promise<void> {
  const reported = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  if (reported.width !== size.width || reported.height !== size.height) {
    sizing.stage = SENDING_SIZE;
    await sendSize(page, size);
    sizing.stage = WAITING_FOR_REPORT;
    await page.waitForFunction(
      ({ width, height }) => window.innerWidth === width && window.innerHeight === height,
      size,
    );
  }
  sizing.endedAt = performance.now();
}

/**
 * The time gotoAtSize spent sizing the page again after its load, counted to `now` while that is not done, and the stage
 * it stands in; undefined for a page it never sized.
 */
export function sizingAfterNavigation(
  page: Page,
  now: number,
): { ms: number; finished: boolean; stage: string } | undefined {
  const sizing = sizingsAfterNavigation.get(page);
  if (!sizing) return undefined;
  return {
    ms: (sizing.endedAt ?? now) - sizing.startedAt,
    finished: sizing.endedAt !== undefined,
    stage: sizing.stage,
  };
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
 * loads. Once loaded, the page's report is read, because the load can take the size off the page; only then is the size
 * sent again and the page's report awaited (see sizeWindow). Every test that sets a size opens its page here.
 */
export async function gotoAtSize(page: Page, url: string, size: WindowSize): Promise<void> {
  const sizing: { startedAt: number; endedAt?: number } = { startedAt: performance.now() };
  sizingsBeforeNavigation.set(page, sizing);
  await sendSize(page, size);
  sizing.endedAt = performance.now();
  await page.goto(url);
  const after: SizingAfterNavigation = { startedAt: performance.now(), stage: READING_SIZE };
  sizingsAfterNavigation.set(page, after);
  await sizeWindow(page, size, after);
}

// The share of the start's own timer that the app's load leaves free for closing the window and the rest of the start.
const RESERVE_DIVISOR = 5;

// How long before the start's own timer every stage of the start ends, so that the start's line is written and names the
// stage that stalled before Playwright's timer closes the fixture.
export const START_MARGIN_MS = 2_000;

/**
 * What a stage of the start has left of its timer (`timerMs`) less START_MARGIN_MS, after `elapsedMs` of it. A timer of 0
 * is no timer at all (Playwright's `--timeout 0` and `--debug`), so a stage then has no limit.
 */
export function stageLimitMs(timerMs: number, elapsedMs = 0): number {
  return timerMs === 0 ? Infinity : timerMs - START_MARGIN_MS - elapsedMs;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** A result that came after its stage was given up on is closed, so that it does not stay open in the browser. */
function closeLate(result: unknown): void {
  const closable = result as { close?: () => Promise<void> } | null;
  if (typeof closable?.close === 'function') {
    void closable.close().catch(() => undefined);
  }
}

/**
 * Runs one stage of the start for at most `leftMs` (no limit when it is Infinity): gives its result with the milliseconds
 * it took, or the stage's name and its limit when it did not finish in time. Its timer is cleared before it returns, and
 * a result that arrives later is closed.
 */
export async function stageWithin<T>(
  stage: string,
  work: () => Promise<T>,
  leftMs: number,
): Promise<{ result: T; ms: number } | { stalled: Stall }> {
  const started = performance.now();
  const answer = await answerWithin(work, leftMs, closeLate);
  if (!answer.answered) return { stalled: { stage, limitMs: answer.waitedMs } };
  return { result: answer.value, ms: performance.now() - started };
}

/** The app's first document and first API answer, or undefined when the app did not answer within the time given. */
async function loadApp(
  page: Page,
  timeoutMs: number,
): Promise<{ document: Response | null; api: Response } | undefined> {
  const began = performance.now();
  const apiAnswer = page.waitForResponse((response) => response.url().includes('/swarmloop-api/'), {
    timeout: timeoutMs,
  });
  try {
    const [document, api] = await Promise.all([page.goto('/', { timeout: timeoutMs }), apiAnswer]);
    const finished = await stageWithin(
      'first API answer',
      () => api.finished(),
      timeoutMs - (performance.now() - began),
    );
    return 'stalled' in finished ? undefined : { document, api };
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
 * whole worker. An app that does not load, with an error of its own, rejects. Every other stage (the context, the window,
 * the closing blank page and the window's close) has what is left of `timerMs` less START_MARGIN_MS; a stage that does
 * not finish in it ends the start, which gives the phases before it and the stage that stalled.
 */
export async function startWorker(
  targets: Pick<WorkerTargets, 'newContext'>,
  baseURL: string | undefined,
  timerMs: number,
): Promise<WorkerReady> {
  const began = performance.now();
  const leftMs = (): number => stageLimitMs(timerMs, performance.now() - began);
  const context = await stageWithin('context', () => targets.newContext({ baseURL }), leftMs());
  if ('stalled' in context) return context;
  const window = await stageWithin('page in its own window', () => openInWindowOfItsOwn(context.result), leftMs());
  if ('stalled' in window) return { ...window, contextMs: context.ms };
  const page = window.result;
  // A timeout of 0 would mean no timeout at all, so what is left is never less than one millisecond.
  const loadTimeoutMs = Math.max(timerMs - timerMs / RESERVE_DIVISOR - (performance.now() - began), 1);
  const { result: loaded, ms } = await timed(() => loadApp(page, loadTimeoutMs));
  const ready: WorkerReady = {
    contextMs: context.ms,
    windowMs: window.ms,
    loadMs: loaded ? ms : undefined,
    firstAnswerMs: loaded?.document ? answerMs(loaded.document.request()) : undefined,
    firstApiAnswerMs: loaded ? answerMs(loaded.api.request()) : undefined,
  };
  // The app stops working before its window closes: an answer of a load that is still going on must not reach a page that
  // is gone, which fails the test that runs next with 'Object with guid ... was not bound in the connection'.
  const blank = await stageWithin('blank page before closing', () => page.goto('about:blank'), leftMs());
  if ('stalled' in blank) return { ...ready, ...blank };
  const closed = await stageWithin('window close', () => page.close(), leftMs());
  return 'stalled' in closed ? { ...ready, ...closed } : ready;
}
