import type { Browser, BrowserContext, Page, Response } from '@playwright/test';
import { answerFailures, type AnswerPage } from '@contract/settled/answers';
import { testDeadlineOf } from '@contract/settled/test-deadline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CdpTraffic } from './cdp-traffic.spec-helpers';
import { rendererFixtures } from './renderer-fixtures.spec-helpers';
import { gotoAtSize, START_MARGIN_MS } from './worker-start.spec-helpers';

// The worker's attach opens the browser's endpoint itself; the fake browser has none, and the fake playwright takes no transport.
vi.mock('./cdp-transport.spec-helpers', () => ({ openTracedTransport: () => Promise.resolve({}) }));

type Fixture = (args: Record<string, unknown>, use: (value: unknown) => Promise<void>, info?: unknown) => Promise<void>;

function fixtureOf(name: keyof typeof rendererFixtures): { run: Fixture } {
  const entry: unknown = rendererFixtures[name];
  if (!Array.isArray(entry)) throw new Error(`fixture ${name} is not a tuple`);
  return { run: entry[0] as Fixture };
}

interface Log {
  events: string[];
  appFails?: boolean;
  /** The fake pages never report the size they were given, as a page that stands in gotoAtSize's wait for it. */
  sizeNeverReported?: boolean;
  /** The handlers the fixtures put on the fake pages, by event. */
  handlers: Record<string, ((arg: unknown) => void)[]>;
}

/** What a page of the fake browser's main frame sends: a navigation request, and a request of its app's code. */
function requestOf(own: boolean, failure?: string): unknown {
  return {
    isNavigationRequest: () => own,
    frame: () => mainFrame,
    failure: () => (failure === undefined ? null : { errorText: failure }),
    resourceType: () => 'document',
  };
}

const mainFrame = {};

function answerOf(): Response {
  return {
    url: () => 'http://x/swarmloop-api/overview',
    request: () => ({ timing: () => ({ responseEnd: 5 }) }),
    finished: () => Promise.resolve(null),
  } as unknown as Response;
}

/** A browser whose contexts open a popup that loads the app at once; every close is written to the log. */
function fakeBrowser(log: Log): Browser {
  const page = (name: string): Page =>
    ({
      close: () => {
        log.events.push(`closed page of ${name}`);
        return Promise.resolve();
      },
      bringToFront: () => Promise.resolve(),
      setViewportSize: () => Promise.resolve(),
      viewportSize: () => null,
      // The page's own read of its size: not the size gotoAtSize was given, so the sizing goes on to the report's wait.
      evaluate: () => Promise.resolve({ width: 1280, height: 720 }),
      waitForFunction: () => (log.sizeNeverReported ? new Promise<void>(() => undefined) : Promise.resolve()),
      goto: () => {
        if (log.appFails) return Promise.reject(new Error('net::ERR_CONNECTION_REFUSED'));
        return Promise.resolve({ request: () => ({ timing: () => ({ responseEnd: 3 }) }) });
      },
      waitForResponse: () => Promise.resolve(answerOf()),
      on: (event: string, handler: (arg: unknown) => void) => {
        (log.handlers[event] ??= []).push(handler);
      },
      mainFrame: () => mainFrame,
      url: () => 'http://app/',
    }) as unknown as Page;
  let count = 0;
  const newContext = (): Promise<BrowserContext> => {
    const name = `context ${++count}`;
    return Promise.resolve({
      newPage: () =>
        Promise.resolve({
          waitForEvent: () => Promise.resolve(page(name)),
          evaluate: () => Promise.resolve(),
          close: () => Promise.resolve(),
        }),
      close: () => {
        log.events.push(`closed ${name}`);
        return Promise.resolve();
      },
    } as unknown as BrowserContext);
  };
  return {
    newContext,
    close: () => {
      log.events.push('closed browser');
      return Promise.resolve();
    },
  } as unknown as Browser;
}

describe('rendererFixtures', () => {
  let log: Log;
  let written: string[];

  beforeEach(() => {
    log = { events: [], handlers: {} };
    written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      written.push(String(text));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function startWorker(): Promise<{ finish: () => Promise<void>; worker: unknown; started: string[] }> {
    const browser = fakeBrowser(log);
    const playwright = { chromium: { connectOverCDP: () => Promise.resolve(browser) } };
    const workerInfo = { project: { use: { baseURL: 'http://app' }, timeout: 30_000 } };
    const started: string[] = [];
    let release!: () => void;
    const attachEnd = new Promise<void>((resolve) => (release = resolve));
    let workerEnd!: () => void;
    const workerDone = new Promise<void>((resolve) => (workerEnd = resolve));
    let attached: unknown;
    const attachTeardown = fixtureOf('attach').run(
      { playwright },
      (value) => {
        attached = value;
        workerEnd();
        return attachEnd;
      },
      workerInfo,
    );
    await workerDone;
    let worker: unknown;
    let workerStarted!: () => void;
    const workerReady = new Promise<void>((resolve) => (workerStarted = resolve));
    let releaseWorker!: () => void;
    const workerEnds = new Promise<void>((resolve) => (releaseWorker = resolve));
    const workerTeardown = fixtureOf('worker').run(
      { attach: attached },
      (value) => {
        worker = value;
        started.push('worker ready');
        workerStarted();
        return workerEnds;
      },
      workerInfo,
    );
    await workerReady;
    return {
      worker,
      started,
      finish: async () => {
        releaseWorker();
        await workerTeardown;
        release();
        await attachTeardown;
      },
    };
  }

  async function runTest(worker: unknown): Promise<{ context: unknown; phases: object }> {
    const noop = () => Promise.resolve();
    let phases: object = {};
    let context: unknown;
    await fixtureOf('phases').run({ worker }, (value) => {
      phases = value as object;
      return noop();
    });
    await fixtureOf('context').run({ worker, baseURL: 'http://app', phases }, (value) => {
      context = value;
      return noop();
    });
    return { context, phases };
  }

  it("a worker's start is done before its first test goes on", async () => {
    const run = await startWorker();
    expect(run.started).toEqual(['worker ready']);
    expect(log.events).toEqual(['closed page of context 1']);
    expect(written.join('')).toContain('worker ready: attach through the CDP door and relay');
    await run.finish();
  });

  it('a worker closes the contexts it opened only at its end', async () => {
    const run = await startWorker();
    await runTest(run.worker);
    await runTest(run.worker);
    expect(log.events).toEqual(['closed page of context 1']);
    await run.finish();
    expect(log.events.slice(1)).toEqual(['closed context 1', 'closed context 2', 'closed context 3', 'closed browser']);
  });

  it('a worker whose app does not load closes the contexts it opened and fails with the error', async () => {
    log.appFails = true;
    const browser = fakeBrowser(log);
    const started = fixtureOf('worker').run(
      { attach: { browser, ms: 1, processToAttachMs: 1 } },
      () => Promise.resolve(),
      { project: { use: { baseURL: 'http://app' }, timeout: 30_000 } },
    );
    await expect(started).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    expect(log.events).toEqual(['closed context 1']);
  });

  it('a worker whose start stalls writes its line naming the stage and fails with it before its timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const browser = { newContext: () => new Promise<BrowserContext>(() => undefined) } as unknown as Browser;
    const started = fixtureOf('worker').run(
      { attach: { browser, ms: 1, processToAttachMs: 1, setupToAttachMs: 1 } },
      () => Promise.resolve(),
      { project: { use: { baseURL: 'http://app' }, timeout: 30_000 } },
    );
    const failed = expect(started).rejects.toThrow('worker start stalled: context did not finish within 28000 ms; ');
    await vi.advanceTimersByTimeAsync(30_000 - START_MARGIN_MS);
    await failed;
    expect(written.join('')).toContain('worker start stalled: context did not finish within 28000 ms; attach');
  });

  it('an attach that never connects writes its stalled line and fails before its timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const playwright = { chromium: { connectOverCDP: () => new Promise<Browser>(() => undefined) } };
    const started = fixtureOf('attach').run({ playwright }, () => Promise.resolve(), {
      project: { timeout: 30_000 },
    });
    const failed = expect(started).rejects.toThrow(
      'worker start stalled: attach through the CDP door and relay did not finish within 28000 ms; ',
    );
    await vi.advanceTimersByTimeAsync(30_000 - START_MARGIN_MS);
    await failed;
    expect(written.join('')).toContain('attach through the CDP door and relay not seen, context not seen');
  });

  it('an attach with no timer, as with --timeout 0, waits for the browser however long it takes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const browser = fakeBrowser(log);
    let connect!: (value: Browser) => void;
    const playwright = { chromium: { connectOverCDP: () => new Promise<Browser>((resolve) => (connect = resolve)) } };
    let attached = false;
    const started = fixtureOf('attach').run(
      { playwright },
      () => {
        attached = true;
        return Promise.resolve();
      },
      { project: { timeout: 0 } },
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    connect(browser);
    await started;
    expect(attached).toBe(true);
    expect(written.join('')).not.toContain('worker start stalled');
  });

  it("a test hands its page a deadline of its start plus the test's timeout, read at each call", async () => {
    const run = await startWorker();
    const testInfo = { title: 'shows tasks', annotations: [] as unknown[], timeout: 30_000 };
    const before = performance.now();
    let deadline: (() => number) | undefined;
    await fixtureOf('deadline').run(
      { worker: run.worker },
      (value) => {
        deadline = value as () => number;
        return Promise.resolve();
      },
      testInfo,
    );
    const after = performance.now();
    expect(deadline?.()).toBeGreaterThanOrEqual(before + 30_000);
    expect(deadline?.()).toBeLessThanOrEqual(after + 30_000);
    testInfo.timeout = 60_000;
    expect(deadline?.()).toBeGreaterThanOrEqual(before + 60_000);
    testInfo.timeout = 0;
    expect(deadline?.()).toBe(Infinity);

    const { context, phases } = await runTest(run.worker);
    let handed: (() => number) | undefined;
    await fixtureOf('page').run(
      { context, phases, worker: run.worker, deadline },
      (page) => {
        handed = testDeadlineOf(page as Page);
        return Promise.resolve();
      },
      testInfo,
    );
    expect(handed).toBe(deadline);
    await run.finish();
  });

  it('a test closes its page at its end and no context', async () => {
    const run = await startWorker();
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as unknown[] };
    await fixtureOf('page').run({ context, phases, worker: run.worker }, () => Promise.resolve(), testInfo);
    expect(log.events).toEqual(['closed page of context 1', 'closed page of context 2']);
    await run.finish();
  });

  it("a test's phase line keeps its existing fields and adds its context", async () => {
    const run = await startWorker();
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as { type: string; description: string }[] };
    await fixtureOf('page').run({ context, phases, worker: run.worker }, () => Promise.resolve(), testInfo);
    expect(testInfo.annotations[0]?.description).toMatch(
      /^phases of shows tasks: page in its own window \d+ ms, app's first answer not seen, first API answer not seen, context \d+ ms, runner's work since the worker's previous step \d+ ms, test steps \d+ ms, page teardown \d+ ms, the page's navigate command sent not seen, answered not seen, the browser's navigation request not seen$/,
    );
    expect(written.at(-1)).toBe(`${testInfo.annotations[0]?.description}\n`);
    await run.finish();
  });

  /** Runs a test's page fixture, with the events the test's page sees while its steps run, and gives its phase line. */
  async function lineOfTestThatSees(events: (emit: (event: string, arg: unknown) => void) => void): Promise<string> {
    const run = await startWorker();
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as { type: string; description: string }[] };
    const emit = (event: string, arg: unknown): void => log.handlers[event]?.forEach((handler) => handler(arg));
    await fixtureOf('page').run(
      { context, phases, worker: run.worker },
      () => {
        events(emit);
        return Promise.resolve();
      },
      testInfo,
    );
    await run.finish();
    return testInfo.annotations[0]?.description ?? '';
  }

  it("a test's phase line names the sizing before the navigation of a page opened at a size", async () => {
    const run = await startWorker();
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as { type: string; description: string }[] };
    await fixtureOf('page').run(
      { context, phases, worker: run.worker },
      (page) => gotoAtSize(page as Page, '/runs', { width: 390, height: 844 }),
      testInfo,
    );
    await run.finish();
    expect(testInfo.annotations[0]?.description).toMatch(
      /, sizing before the navigation \d+ ms, sizing after the navigation \d+ ms$/,
    );
  });

  it("a test's phase line says where a test that ran out of time stood: in the page's size report, with a command unanswered", async () => {
    log.sizeNeverReported = true;
    const run = await startWorker();
    const { traffic } = run.worker as { traffic: CdpTraffic };
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as { type: string; description: string }[] };
    await fixtureOf('page').run(
      { context, phases, worker: run.worker },
      async (page) => {
        traffic.note('sent', { id: 7, method: 'Page.navigate', sessionId: 'S-PAGE' });
        traffic.note('received', { id: 7, sessionId: 'S-PAGE' });
        traffic.note('sent', { id: 8, method: 'Emulation.setDeviceMetricsOverride', sessionId: 'S-PAGE' });
        void gotoAtSize(page as Page, '/runs', { width: 390, height: 844 });
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      },
      testInfo,
    );
    await run.finish();
    expect(testInfo.annotations[0]?.description).toMatch(
      /, sizing before the navigation \d+ ms, sizing after the navigation \d+ ms \(not finished, waiting for the page's report of its size\), the page's oldest unanswered command Emulation\.setDeviceMetricsOverride sent \d+ ms$/,
    );
  });

  it("a test's phase line names the navigation's request and response", async () => {
    const own = requestOf(true);
    const line = await lineOfTestThatSees((emit) => {
      emit('request', own);
      emit('response', { url: () => 'http://app/', request: () => own, status: () => 200 });
    });
    expect(line).toMatch(
      /page teardown \d+ ms, navigation's request \d+ ms, navigation's response 200 at \d+ ms, navigation's failure none, the page's navigate command sent not seen, answered not seen, the browser's navigation request not seen$/,
    );
  });

  it("a test's phase line names a navigation that failed, and takes no other request for it", async () => {
    const own = requestOf(true, 'net::ERR_TIMED_OUT');
    const line = await lineOfTestThatSees((emit) => {
      emit('request', own);
      emit('request', requestOf(false));
      emit('requestfailed', own);
    });
    expect(line).toMatch(
      /navigation's request \d+ ms, navigation's response not seen, navigation's failure net::ERR_TIMED_OUT, the page's navigate command sent not seen, answered not seen, the browser's navigation request not seen$/,
    );
  });

  it("a test's phase line has no navigation fields when its page sent no navigation request", async () => {
    const line = await lineOfTestThatSees((emit) => emit('request', requestOf(false)));
    expect(line).not.toContain("navigation's");
  });

  it("a page's failed answer from its app is named by settledPage's answer check", async () => {
    const run = await startWorker();
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows runs', annotations: [] as { type: string; description: string }[] };
    let failures: string[] = [];
    await fixtureOf('page').run(
      { context, phases, worker: run.worker },
      async (page) => {
        const fetch = { resourceType: () => 'fetch', method: () => 'GET' };
        log.handlers.response?.forEach((handler) =>
          handler({ url: () => 'http://app/swarmloop-api/runs', status: () => 500, request: () => fetch }),
        );
        failures = await answerFailures(page as AnswerPage);
      },
      testInfo,
    );
    await run.finish();
    expect(failures).toEqual(["the page's request GET /swarmloop-api/runs answered 500"]);
  });

  it("a test's phase line says where the browser's navigation stopped, and the test's end stops the watch", async () => {
    const run = await startWorker();
    const { traffic } = run.worker as { traffic: CdpTraffic };
    const { context, phases } = await runTest(run.worker);
    const testInfo = { title: 'shows tasks', annotations: [] as { type: string; description: string }[] };
    await fixtureOf('page').run(
      { context, phases, worker: run.worker },
      () => {
        traffic.note('sent', { id: 7, method: 'Page.navigate', sessionId: 'S-PAGE' });
        traffic.note('received', { id: 7, sessionId: 'S-PAGE' });
        return Promise.resolve();
      },
      testInfo,
    );
    traffic.note('received', {
      method: 'Network.requestWillBeSent',
      sessionId: 'S-PAGE',
      params: { type: 'Document' },
    });
    await run.finish();
    expect(testInfo.annotations[0]?.description).toMatch(
      /page teardown \d+ ms, the page's navigate command sent \d+ ms, answered \d+ ms, the browser's navigation request not seen, the page's oldest unanswered command none$/,
    );
    expect((phases as { browserNavigation?: { requestMs?: number } }).browserNavigation?.requestMs).toBeUndefined();
  });
});
