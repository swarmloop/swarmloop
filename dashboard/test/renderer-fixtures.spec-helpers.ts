import type {
  Browser,
  BrowserContext,
  Fixtures,
  Page,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  Request,
} from '@playwright/test';
import { watchAnswers } from '@contract/settled/answers';
import { handTestDeadline } from '@contract/settled/test-deadline';
import { CdpTraffic } from './cdp-traffic.spec-helpers';
import { openTracedTransport } from './cdp-transport.spec-helpers';
import { answerMs, phaseLine, timed, workerLine, type Phases, type WorkerReady } from './phase-lines.spec-helpers';
import {
  openInWindowOfItsOwn,
  sizingAfterNavigation,
  sizingBeforeNavigation,
  stageWithin,
  stageLimitMs,
  startWorker,
} from './worker-start.spec-helpers';
import { WorkerTargets } from './worker-targets.spec-helpers';

// The renderer's browser is shared by every worker, and in a swarmloop browser check so is its one context, but each
// worker's connection sees only its own pages there. So a worker attaches once and loads its app once in a window of its
// own before its first test, and a test makes its own context. Every test works in a window of its own (see
// openInWindowOfItsOwn).
//
// Outside a swarmloop check a connection's default context holds the pages that the other workers opened, and Playwright
// starts its trace recording on every context of a worker at the start of a test, so a page or context that another worker
// closes while that start runs fails the test with 'Target page, context or browser has been closed'. So no context closes
// while tests run: the worker's owner of contexts closes every context the worker opened, and then its connection, at the
// worker's end. A page still closes at the end of its test: a page left open stays in every later test's trace and
// failure screenshots of that worker, which then show blank pages in place of the failing one. A worker fixture runs on a
// timer of its own that Playwright gives it (the project's test timeout), so the worker's start, which the `worker`
// fixture makes before the first test's own fixtures go on, does not run on the first test's timer. Every stage of that
// start ends a margin before the fixture's timer and the line of the start is written whether it finished or not, so a
// stalled start names its stage. A test's own deadline reaches the settled rule through the `deadline` fixture, so the
// waits of a test report before its timeout closes the page.

const setupLoadedMs = performance.now();

/** A worker's one attach through the CDP door and relay. */
interface Attach {
  browser: Browser;
  /** The CDP messages of this connection, which a test's page reads its navigate command's fate from. */
  traffic: CdpTraffic;
  ms: number;
  /** The worker process's time when the attach began (Node's performance clock starts with the process). */
  processToAttachMs: number;
  /** From this module's load to the attach: the rest of the test file's load and the runner's work for the first test. */
  setupToAttachMs: number;
}

/** A worker that has finished its start: the owner of its contexts, and the time of the worker's last step. */
interface WorkerState {
  targets: WorkerTargets;
  traffic: CdpTraffic;
  lastStepAt: number;
}

/**
 * Writes the line of a worker's start, and fails with it when a stage of the start stalled, so that the failure names the
 * stage before Playwright's timer closes the fixture.
 */
function reportWorkerStart(
  attachMs: number | undefined,
  ready: WorkerReady,
  attach: Pick<Attach, 'processToAttachMs' | 'setupToAttachMs'>,
): void {
  const wholeMs = performance.now() - attach.processToAttachMs;
  const line = workerLine(attachMs, ready, { ...attach, wholeMs });
  process.stdout.write(`${line}\n`);
  if (ready.stalled) throw new Error(line);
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

/**
 * Keeps the page's last navigation of its main frame in the phases: when its request was sent, its response and why it
 * failed, so that a test whose page never loaded says where its navigation stopped. The times count from `since`.
 */
function watchNavigation(page: Page, phases: Phases, since: number): void {
  const isOwn = (request: Request): boolean => request.isNavigationRequest() && request.frame() === page.mainFrame();
  let current: Request | undefined;
  page.on('request', (request) => {
    if (!isOwn(request)) return;
    current = request;
    phases.navigation = { requestMs: performance.now() - since };
  });
  page.on('response', (response) => {
    if (response.request() !== current || !phases.navigation) return;
    phases.navigation.status = response.status();
    phases.navigation.responseMs = performance.now() - since;
  });
  page.on('requestfailed', (request) => {
    if (request !== current || !phases.navigation) return;
    phases.navigation.failure = request.failure()?.errorText ?? 'unknown';
  });
}

export interface RendererTestFixtures {
  /** The `performance.now` time the test gives up at, read at each call so that a change of its timeout is followed. */
  deadline: () => number;
  context: BrowserContext;
  page: Page;
  phases: Phases;
}

export interface RendererWorkerFixtures {
  attach: Attach;
  worker: WorkerState;
}

export const rendererFixtures: Fixtures<
  RendererTestFixtures,
  RendererWorkerFixtures,
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
> = {
  attach: [
    async ({ playwright }, use, workerInfo) => {
      const processToAttachMs = performance.now();
      const traffic = new CdpTraffic();
      const connected = await stageWithin(
        'attach through the CDP door and relay',
        async () =>
          playwright.chromium.connectOverCDP(await openTracedTransport(process.env.SWARMLOOP_CDP_URL ?? '', traffic)),
        stageLimitMs(workerInfo.project.timeout),
      );
      const times = { processToAttachMs, setupToAttachMs: processToAttachMs - setupLoadedMs };
      if ('stalled' in connected) {
        reportWorkerStart(undefined, connected, times);
        return;
      }
      await use({ browser: connected.result, traffic, ms: connected.ms, ...times });
      await connected.result.close();
    },
    { scope: 'worker' },
  ],
  worker: [
    async ({ attach }, use, workerInfo) => {
      const targets = new WorkerTargets(attach.browser);
      try {
        const ready = await startWorker(targets, workerInfo.project.use.baseURL, workerInfo.project.timeout);
        reportWorkerStart(attach.ms, ready, attach);
        await use({ targets, traffic: attach.traffic, lastStepAt: performance.now() });
      } finally {
        await targets.closeAll();
      }
    },
    { scope: 'worker' },
  ],
  deadline: [
    async ({ worker: _worker }, use, testInfo) => {
      const startedAt = performance.now();
      await use(() => startedAt + (testInfo.timeout || Infinity));
    },
    { scope: 'test', auto: true },
  ],
  phases: [
    async ({ worker }, use) => {
      await use({ sincePreviousStepMs: performance.now() - worker.lastStepAt });
    },
    { scope: 'test' },
  ],
  context: [
    async ({ worker, baseURL, phases }, use) => {
      const { result: context, ms } = await timed(() => worker.targets.newContext({ baseURL }));
      phases.contextMs = ms;
      await use(context);
    },
    { scope: 'test' },
  ],
  page: [
    async ({ context, phases, worker, deadline }, use, testInfo) => {
      const { result: page, ms } = await timed(() => openInWindowOfItsOwn(context));
      phases.windowMs = ms;
      watchAnswers(page);
      handTestDeadline(page, deadline);
      watchFirstAnswers(page, phases);
      const handedOutAt = performance.now();
      watchNavigation(page, phases, handedOutAt);
      const stopWatchingTraffic = worker.traffic.watchNavigation(phases, handedOutAt);
      await use(page);
      phases.sizingBeforeNavigation = sizingBeforeNavigation(page, performance.now());
      phases.sizingAfterNavigation = sizingAfterNavigation(page, performance.now());
      phases.stepsMs = performance.now() - handedOutAt;
      stopWatchingTraffic();
      phases.teardownMs = (await timed(() => page.close())).ms;
      const line = phaseLine(testInfo.title, phases);
      process.stdout.write(`${line}\n`);
      testInfo.annotations.push({ type: 'phases', description: line });
      worker.lastStepAt = performance.now();
    },
    { scope: 'test' },
  ],
};
