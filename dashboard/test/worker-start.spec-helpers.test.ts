import type { BrowserContext, Page, Response } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerReady } from './phase-lines.spec-helpers';
import {
  gotoAtSize,
  sizingAfterNavigation,
  sizingBeforeNavigation,
  stageLimitMs,
  stageWithin,
  START_MARGIN_MS,
  startWorker,
} from './worker-start.spec-helpers';
import type { WorkerTargets } from './worker-targets.spec-helpers';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function answerOf(responseEnd: number, finishes = true): Response {
  return {
    url: () => 'http://x/swarmloop-api/overview',
    request: () => ({ timing: () => ({ responseEnd }) }),
    finished: () => (finishes ? Promise.resolve(null) : new Promise<null>(() => undefined)),
  } as unknown as Response;
}

/**
 * Targets whose one context opens a popup window; the app's first document and first API answer are driven by the test.
 * With `windowCloses: false` the window's close never answers.
 */
function fakeTargets({ windowCloses = true }: { windowCloses?: boolean } = {}): {
  targets: Pick<WorkerTargets, 'newContext'>;
  options: unknown[];
  closed: string[];
  order: string[];
  limits: unknown[];
  document: Deferred<Response>;
  api: Deferred<Response>;
} {
  const closed: string[] = [];
  const order: string[] = [];
  const options: unknown[] = [];
  const limits: unknown[] = [];
  const document = deferred<Response>();
  const api = deferred<Response>();
  const popup = {
    waitForResponse: (_matches: unknown, given: unknown) => {
      limits.push(given);
      return api.promise;
    },
    goto: (url: string, given: unknown) => {
      if (url === 'about:blank') {
        closed.push('window to a blank page');
        return Promise.resolve(null);
      }
      limits.push(given);
      return document.promise;
    },
    bringToFront: () => {
      order.push('window brought to front');
      return Promise.resolve();
    },
    close: () => {
      closed.push('window');
      return windowCloses ? Promise.resolve() : new Promise<void>(() => undefined);
    },
  } as unknown as Page;
  const opener = {
    waitForEvent: () => Promise.resolve(popup),
    evaluate: () => Promise.resolve(),
    close: () => {
      closed.push('opener');
      order.push('opener closed');
      return Promise.resolve();
    },
  } as unknown as Page;
  const context = {
    newPage: () => Promise.resolve(opener),
    close: () => {
      closed.push('context');
      return Promise.resolve();
    },
  } as unknown as BrowserContext;
  const targets = {
    newContext: (given: unknown) => {
      options.push(given);
      return Promise.resolve(context);
    },
  } as unknown as Pick<WorkerTargets, 'newContext'>;
  return { targets, options, closed, order, limits, document, api };
}

const TIMER_MS = 30_000;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

describe('startWorker', () => {
  it('stays pending until the app has loaded and answered from its API, then gives the phases it took', async () => {
    const fake = fakeTargets();
    let ready: WorkerReady | undefined;
    const started = startWorker(fake.targets, 'http://app', TIMER_MS).then((value) => {
      ready = value;
    });
    fake.document.resolve(answerOf(120));
    await settle();
    expect(ready).toBeUndefined();

    fake.api.resolve(answerOf(340));
    await started;
    expect(ready?.firstAnswerMs).toBe(120);
    expect(ready?.firstApiAnswerMs).toBe(340);
    expect(ready?.loadMs).toBeGreaterThanOrEqual(0);
    expect(fake.options).toEqual([{ baseURL: 'http://app' }]);
  });

  it("closes its window during the start, but not its context, which stays with the worker's owner", async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.targets, undefined, TIMER_MS);
    expect(fake.closed).toEqual(['opener', 'window to a blank page', 'window']);
  });

  it('brings its window to the front once its opener is gone', async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.targets, undefined, TIMER_MS);
    expect(fake.order).toEqual(['opener closed', 'window brought to front']);
  });

  it("fails with the error of an app that does not load, and leaves its context to the worker's owner", async () => {
    const fake = fakeTargets();
    fake.document.reject(new Error('net::ERR_CONNECTION_REFUSED'));
    const started = startWorker(fake.targets, 'http://app', TIMER_MS);
    await expect(started).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    expect(fake.closed).not.toContain('context');
  });

  it("gives the app the time that is left of the start's own timer, and no more", async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    await startWorker(fake.targets, undefined, TIMER_MS);
    const [load, answer] = fake.limits as { timeout: number }[];
    expect(load.timeout).toBe(answer.timeout);
    expect(load.timeout).toBeLessThanOrEqual(TIMER_MS * 0.8);
    expect(load.timeout).toBeGreaterThan(TIMER_MS * 0.7);
  });

  it('leaves its first load to the first test when the app has not answered in time, and still finishes', async () => {
    const fake = fakeTargets();
    const timeout = Object.assign(new Error('page.goto: Timeout 24000ms exceeded.'), { name: 'TimeoutError' });
    fake.document.reject(timeout);
    fake.api.reject(timeout);
    const ready = await startWorker(fake.targets, 'http://app', TIMER_MS);
    expect(ready.loadMs).toBeUndefined();
    expect(ready.firstAnswerMs).toBeUndefined();
    expect(ready.firstApiAnswerMs).toBeUndefined();
    expect(fake.closed).toEqual(['opener', 'window to a blank page', 'window']);
  });
});

describe('startWorker within its timer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the window close when it never answers, with the stages before it, before the timer', async () => {
    const fake = fakeTargets({ windowCloses: false });
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    const started = startWorker(fake.targets, undefined, TIMER_MS);
    await vi.advanceTimersByTimeAsync(TIMER_MS - START_MARGIN_MS);
    const ready = await started;
    expect(ready.stalled).toEqual({ stage: 'window close', limitMs: TIMER_MS - START_MARGIN_MS });
    expect(ready.contextMs).toBeDefined();
    expect(ready.windowMs).toBeDefined();
    expect(ready.firstApiAnswerMs).toBe(2);
    expect(performance.now()).toBeLessThan(TIMER_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('names the context when it never opens, and goes no further', async () => {
    const fake = fakeTargets();
    const targets = { newContext: () => new Promise<BrowserContext>(() => undefined) };
    const started = startWorker(targets, undefined, TIMER_MS);
    await vi.advanceTimersByTimeAsync(TIMER_MS - START_MARGIN_MS);
    expect(await started).toEqual({ stalled: { stage: 'context', limitMs: TIMER_MS - START_MARGIN_MS } });
    expect(fake.closed).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts the stages after the first against what the earlier ones left', async () => {
    const fake = fakeTargets({ windowCloses: false });
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    const opens = deferred<void>();
    const targets = {
      newContext: async (options: unknown) => {
        await opens.promise;
        return fake.targets.newContext(options as never);
      },
    };
    const started = startWorker(targets, undefined, TIMER_MS);
    await vi.advanceTimersByTimeAsync(10_000);
    opens.resolve();
    await vi.advanceTimersByTimeAsync(TIMER_MS - START_MARGIN_MS - 10_000);
    expect((await started).stalled).toEqual({ stage: 'window close', limitMs: TIMER_MS - START_MARGIN_MS - 10_000 });
  });

  it('puts no limit on a stage when the start has no timer, as with --timeout 0', async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2));
    const opens = deferred<void>();
    const targets = {
      newContext: async (options: unknown) => {
        await opens.promise;
        return fake.targets.newContext(options as never);
      },
    };
    const started = startWorker(targets, undefined, 0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    opens.resolve();
    const ready = await started;
    expect(ready.stalled).toBeUndefined();
    expect(ready.contextMs).toBeGreaterThanOrEqual(10 * 60_000);
    expect(stageLimitMs(0, 5_000)).toBe(Infinity);
    expect(stageLimitMs(TIMER_MS, 5_000)).toBe(TIMER_MS - START_MARGIN_MS - 5_000);
  });

  it('counts an API answer that never finishes as a load that gave up, and still finishes the start', async () => {
    const fake = fakeTargets();
    fake.document.resolve(answerOf(1));
    fake.api.resolve(answerOf(2, false));
    const started = startWorker(fake.targets, undefined, TIMER_MS);
    await vi.advanceTimersByTimeAsync(TIMER_MS - TIMER_MS / 5);
    const ready = await started;
    expect(ready.stalled).toBeUndefined();
    expect(ready.loadMs).toBeUndefined();
    expect(ready.firstApiAnswerMs).toBeUndefined();
    expect(fake.closed).toEqual(['opener', 'window to a blank page', 'window']);
  });
});

describe('stageWithin', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the result of a stage that finishes, and leaves no timer behind', async () => {
    const outcome = await stageWithin('stage', () => Promise.resolve('done'), 1_000);
    expect(outcome).toEqual({ result: 'done', ms: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes a result that arrives after its stage was given up on', async () => {
    const late = deferred<{ close: () => Promise<void> }>();
    let closed = false;
    const staged = stageWithin('window', () => late.promise, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await staged).toEqual({ stalled: { stage: 'window', limitMs: 100 } });
    late.resolve({
      close: () => {
        closed = true;
        return Promise.resolve();
      },
    });
    await settle();
    expect(closed).toBe(true);
  });

  it('gives the error of a stage that fails, not a stall', async () => {
    await expect(stageWithin('stage', () => Promise.reject(new Error('boom')), 1_000)).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });
});

interface Size {
  width: number;
  height: number;
}

/**
 * A page that behaves as the failed check's page did: a size is sent only when it differs from the last one sent, and a
 * `goto` leaves the page at 1280x720 whatever was sent. `reportsSent: false` leaves the reported size to the test, and
 * `sendEnds: false` leaves a sent size never acknowledged, and `sendEndsAfterGoto: false` only a size sent after a `goto`.
 * `sentAtGoto` holds the last size sent when each `goto` was called. `gotoKeepsSize: true` leaves the page at the size it
 * had before a `goto`, and `readEnds: false` leaves the page's own read of its size never answered.
 */
function fakeSizedPage(
  reportsSent = true,
  sendEnds = true,
  sendEndsAfterGoto = true,
  { gotoKeepsSize = false, readEnds = true }: { gotoKeepsSize?: boolean; readEnds?: boolean } = {},
): {
  page: Page;
  sent: Size[];
  urls: string[];
  sentAtGoto: (Size | undefined)[];
  report: (width: number, height: number) => void;
} {
  const sent: Size[] = [];
  const urls: string[] = [];
  const sentAtGoto: (Size | undefined)[] = [];
  const pending: (() => void)[] = [];
  let last: Size | undefined;
  let navigated = false;
  const report = (width: number, height: number): void => {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    pending.forEach((check) => check());
  };
  const page = {
    setViewportSize: (size: Size) => {
      if (last?.width !== size.width || last.height !== size.height) {
        last = size;
        sent.push(size);
        if (reportsSent) report(size.width, size.height);
      }
      const ends = sendEnds && (sendEndsAfterGoto || !navigated);
      return ends ? Promise.resolve() : new Promise<void>(() => undefined);
    },
    viewportSize: () => last ?? null,
    evaluate: (read: () => Size) => (readEnds ? Promise.resolve(read()) : new Promise<Size>(() => undefined)),
    goto: (url: string) => {
      navigated = true;
      urls.push(url);
      sentAtGoto.push(last);
      if (!gotoKeepsSize) report(1280, 720);
      return Promise.resolve(null);
    },
    waitForFunction: <Arg>(predicate: (arg: Arg) => boolean, arg: Arg) =>
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (predicate(arg)) resolve();
        };
        pending.push(check);
        check();
      }),
  } as unknown as Page;
  return { page, sent, urls, sentAtGoto, report };
}

describe('gotoAtSize', () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  afterEach(() => {
    Object.assign(window, { innerWidth: original.width, innerHeight: original.height });
  });

  it('stays pending until the page itself reports the size, before and after the load', async () => {
    const fake = fakeSizedPage(false);
    let done = false;
    const opened = gotoAtSize(fake.page, '/runs', { width: 390, height: 844 }).then(() => {
      done = true;
    });
    await settle();
    expect(fake.urls).toEqual(['/runs']);
    expect(done).toBe(false);

    fake.report(1280, 844);
    await settle();
    expect(done).toBe(false);

    fake.report(390, 844);
    await opened;
    expect(done).toBe(true);
  });

  it('sends its navigation once the size is sent, without waiting for the page to report it', async () => {
    const fake = fakeSizedPage(false);
    void gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    await settle();
    expect(fake.urls).toEqual(['/runs']);
    expect(fake.sentAtGoto).toEqual([{ width: 390, height: 844 }]);
  });

  it('records the sizing before the navigation, finished once the size is sent', async () => {
    const fake = fakeSizedPage();
    expect(sizingBeforeNavigation(fake.page, 5)).toBeUndefined();
    await gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    const sizing = sizingBeforeNavigation(fake.page, performance.now());
    expect(sizing?.finished).toBe(true);
    expect(sizing?.ms).toBeGreaterThanOrEqual(0);
  });

  it('records a sizing that has not finished, and sends no navigation during it', async () => {
    const fake = fakeSizedPage(true, false);
    void gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    await settle();
    expect(fake.urls).toEqual([]);
    const sizing = sizingBeforeNavigation(fake.page, performance.now() + 1000);
    expect(sizing?.finished).toBe(false);
    expect(sizing?.ms).toBeGreaterThanOrEqual(1000);
  });

  it('records the sizing after the navigation, finished once the page reports the size', async () => {
    const fake = fakeSizedPage();
    await gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    const sizing = sizingAfterNavigation(fake.page, performance.now());
    expect(sizing?.finished).toBe(true);
    expect(sizing?.ms).toBeGreaterThanOrEqual(0);
  });

  it("records a sizing after the navigation that stands waiting for the page's report of its size", async () => {
    const fake = fakeSizedPage(false);
    void gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    await settle();
    const sizing = sizingAfterNavigation(fake.page, performance.now() + 1000);
    expect(sizing?.finished).toBe(false);
    expect(sizing?.stage).toBe("waiting for the page's report of its size");
    expect(sizing?.ms).toBeGreaterThanOrEqual(1000);
  });

  it('records a sizing after the navigation that stands sending the size when only that size is never acknowledged', async () => {
    const fake = fakeSizedPage(true, true, false);
    void gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    await settle();
    expect(fake.urls).toEqual(['/runs']);
    expect(sizingBeforeNavigation(fake.page, performance.now())?.finished).toBe(true);
    const sizing = sizingAfterNavigation(fake.page, performance.now());
    expect(sizing?.finished).toBe(false);
    expect(sizing?.stage).toBe('sending the size');
  });

  it('sends no size after a load that kept the size, and is done at once', async () => {
    const fake = fakeSizedPage(true, true, true, { gotoKeepsSize: true });
    await gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    expect(fake.sent).toEqual([{ width: 390, height: 844 }]);
    expect(sizingAfterNavigation(fake.page, performance.now())?.finished).toBe(true);
  });

  it("records a sizing after the navigation that stands reading the page's size when the read never answers", async () => {
    const fake = fakeSizedPage(true, true, true, { readEnds: false });
    void gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    await settle();
    const sizing = sizingAfterNavigation(fake.page, performance.now() + 1000);
    expect(sizing?.finished).toBe(false);
    expect(sizing?.stage).toBe("reading the page's size");
  });

  it('records no sizing after the navigation for a page that was never sized', () => {
    expect(sizingAfterNavigation(fakeSizedPage().page, 5)).toBeUndefined();
  });

  it('leaves the page at the size after a load that took the size off it', async () => {
    const fake = fakeSizedPage();
    await gotoAtSize(fake.page, '/runs', { width: 390, height: 844 });
    expect(fake.urls).toEqual(['/runs']);
    expect([window.innerWidth, window.innerHeight]).toEqual([390, 844]);
    expect(fake.sent.at(-1)).toEqual({ width: 390, height: 844 });
  });
});
