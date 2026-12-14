import type { Request } from '@playwright/test';

/** Runs the work and gives its result with the milliseconds it took. */
export async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await work();
  return { result, ms: performance.now() - start };
}

/** A request's own time to its last byte, from Playwright's request timing. */
export function answerMs(request: Pick<Request, 'timing'>): number {
  return request.timing().responseEnd;
}

/** A time in whole milliseconds, or 'not seen' for a phase that was not seen; the lines of a worker and of a test use it. */
function formatMs(value: number | undefined): string {
  return value === undefined ? 'not seen' : `${Math.round(value)} ms`;
}

/** What a worker's start made ready, and where its time went; the phases are the ones a test's own line carries. */
export interface WorkerReady {
  contextMs: number;
  windowMs: number;
  /** The wall time of the app's load, from the start of its navigation to the end of its first API answer; not seen when it gave up. */
  loadMs?: number;
  firstAnswerMs?: number;
  firstApiAnswerMs?: number;
}

/** The time a worker's start took outside its warm-up: before it began, and as a whole. */
interface WorkerStart {
  /** The worker process's time up to the start of its attach: process boot, test file load and the first test's runner work. */
  processToAttachMs: number;
  /** The part of it after the test setup's own load: the rest of the test file's load and the runner's work for the first test. */
  setupToAttachMs: number;
  /** From the start of the attach to the worker being ready. */
  wholeMs: number;
}

/** The one line of a worker's start: the phases it waited in before its first test. */
export function workerLine(attachMs: number, ready: WorkerReady, start: WorkerStart): string {
  return (
    `worker ready: attach through the CDP door and relay ${formatMs(attachMs)}, context ${formatMs(ready.contextMs)}, ` +
    `page in its own window ${formatMs(ready.windowMs)}, app's first answer ${formatMs(ready.firstAnswerMs)}, ` +
    `first API answer ${formatMs(ready.firstApiAnswerMs)}, worker process start to attach ${formatMs(start.processToAttachMs)}, ` +
    `app load up to its first API answer ${formatMs(ready.loadMs)}, test setup loaded to attach ${formatMs(start.setupToAttachMs)}, whole start ${formatMs(start.wholeMs)}`
  );
}

// Where a test spends its time, before its own steps, in them and after them: each phase is timed and written as one line,
// so a slow test shows which phase it waited in. The worker's start, which the first test of a worker would otherwise
// carry, has its own line.
export interface Phases {
  windowMs?: number;
  firstAnswerMs?: number;
  firstApiAnswerMs?: number;
  contextMs?: number;
  sincePreviousStepMs?: number;
  /** The test's own steps: from its page handed out to the page's teardown. */
  stepsMs?: number;
  teardownMs?: number;
  /** The last navigation of the test's page's main frame; unset when the page sent no navigation request. */
  navigation?: Navigation;
}

/**
 * One navigation of a page's main frame, in milliseconds from the start of the test's steps: when its request was sent,
 * and what became of it. It tells a navigation that was never sent from one that was sent and not answered, and from one
 * that failed.
 */
interface Navigation {
  requestMs: number;
  responseMs?: number;
  status?: number;
  /** The browser's own text of why the request failed. */
  failure?: string;
}

function navigationFields(navigation: Navigation): string {
  const response =
    navigation.status === undefined ? 'not seen' : `${navigation.status} at ${formatMs(navigation.responseMs)}`;
  return (
    `, navigation's request ${formatMs(navigation.requestMs)}, navigation's response ${response}, ` +
    `navigation's failure ${navigation.failure ?? 'none'}`
  );
}

/** The one line of a test. A line without the navigation's fields means the page sent no navigation request. */
export function phaseLine(title: string, phases: Phases): string {
  return (
    `phases of ${title}: page in its own window ${formatMs(phases.windowMs)}, ` +
    `app's first answer ${formatMs(phases.firstAnswerMs)}, first API answer ${formatMs(phases.firstApiAnswerMs)}, ` +
    `context ${formatMs(phases.contextMs)}, runner's work since the worker's previous step ${formatMs(phases.sincePreviousStepMs)}, ` +
    `test steps ${formatMs(phases.stepsMs)}, page teardown ${formatMs(phases.teardownMs)}` +
    (phases.navigation ? navigationFields(phases.navigation) : '')
  );
}
