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

/** The stage of a worker's start that did not finish within the time it had (`limitMs`). */
export interface Stall {
  stage: string;
  limitMs: number;
}

/**
 * What a worker's start made ready, and where its time went; the phases are the ones a test's own line carries. A start
 * that `stalled` carries the phases of the stages before the one that did.
 */
export interface WorkerReady {
  stalled?: Stall;
  contextMs?: number;
  windowMs?: number;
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

/**
 * The one line of a worker's start: the phases it waited in before its first test. A start that stalled begins with the
 * stage that did not finish and the time it had; a phase not reached is not seen.
 */
export function workerLine(attachMs: number | undefined, ready: WorkerReady, start: WorkerStart): string {
  const opening = ready.stalled
    ? `worker start stalled: ${ready.stalled.stage} did not finish within ${Math.round(ready.stalled.limitMs)} ms; `
    : 'worker ready: ';
  return (
    `${opening}attach through the CDP door and relay ${formatMs(attachMs)}, context ${formatMs(ready.contextMs)}, ` +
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
  /** What the worker's connection carried of the page's last navigate command; unset when it was not watched. */
  browserNavigation?: BrowserNavigation;
  /**
   * The time gotoAtSize spent giving the page its size before it sent the navigation; not finished when the test ended
   * during it. Unset when the test opened no page at a size.
   */
  sizingBeforeNavigation?: { ms: number; finished: boolean };
  /**
   * The time gotoAtSize spent sizing the page again after its load, and the stage it stood in when the test ended during
   * it (sending the size, or waiting for the page's report of it). Unset when the test opened no page at a size.
   */
  sizingAfterNavigation?: { ms: number; finished: boolean; stage: string };
  /**
   * The oldest command of the page's session that the browser had not answered when the test's steps ended, in
   * milliseconds from the start of the test's steps; null when every command was answered. Unset when the connection was
   * not watched or the page sent no navigate command.
   */
  unansweredCommand?: { method: string; sentMs: number } | null;
}

/**
 * What the worker's own connection to the browser carried of the page's last navigate command (Page.navigate), in
 * milliseconds from the start of the test's steps: the command it sent, the browser's answer to it and the browser's first
 * document request on the page's session. Playwright's API shows none of the three, so they are read from the messages.
 */
interface BrowserNavigation {
  sentMs?: number;
  answeredMs?: number;
  requestMs?: number;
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

function browserNavigationFields(browserNavigation: BrowserNavigation): string {
  return (
    `, the page's navigate command sent ${formatMs(browserNavigation.sentMs)}, ` +
    `answered ${formatMs(browserNavigation.answeredMs)}, ` +
    `the browser's navigation request ${formatMs(browserNavigation.requestMs)}`
  );
}

function sizingFields(sizing: { ms: number; finished: boolean }): string {
  return `, sizing before the navigation ${formatMs(sizing.ms)}${sizing.finished ? '' : ' (not finished)'}`;
}

function sizingAfterFields(sizing: { ms: number; finished: boolean; stage: string }): string {
  return `, sizing after the navigation ${formatMs(sizing.ms)}${sizing.finished ? '' : ` (not finished, ${sizing.stage})`}`;
}

function unansweredCommandFields(command: { method: string; sentMs: number } | null): string {
  if (!command) return ", the page's oldest unanswered command none";
  return `, the page's oldest unanswered command ${command.method} sent ${formatMs(command.sentMs)}`;
}

/**
 * The one line of a test. A line without the navigation's fields means the page sent no navigation request.
 * The navigate command's fields come last and only when the connection was watched.
 * The command not sent means the page never sent a navigate command.
 * Sent and not answered means the command or its answer was lost between the connection and the browser.
 * Answered with no browser request means the browser held the navigation's request.
 * A browser request with no navigation fields means the page did not take the browser's events.
 * The sizing before the navigation comes after them, for a page opened at a size: the time the page took to get its size
 * before its navigation was sent, and not finished when the test ended during it.
 * The sizing after the navigation follows it: the time the page took to be sized again after its load, and, when the test
 * ended during it, the stage it stood in.
 * The page's oldest unanswered command comes last: the method of the oldest command of the page's session that the browser
 * had not answered when the test's steps ended, or none when it had answered every one.
 */
export function phaseLine(title: string, phases: Phases): string {
  return (
    `phases of ${title}: page in its own window ${formatMs(phases.windowMs)}, ` +
    `app's first answer ${formatMs(phases.firstAnswerMs)}, first API answer ${formatMs(phases.firstApiAnswerMs)}, ` +
    `context ${formatMs(phases.contextMs)}, runner's work since the worker's previous step ${formatMs(phases.sincePreviousStepMs)}, ` +
    `test steps ${formatMs(phases.stepsMs)}, page teardown ${formatMs(phases.teardownMs)}` +
    (phases.navigation ? navigationFields(phases.navigation) : '') +
    (phases.browserNavigation ? browserNavigationFields(phases.browserNavigation) : '') +
    (phases.sizingBeforeNavigation ? sizingFields(phases.sizingBeforeNavigation) : '') +
    (phases.sizingAfterNavigation ? sizingAfterFields(phases.sizingAfterNavigation) : '') +
    (phases.unansweredCommand === undefined ? '' : unansweredCommandFields(phases.unansweredCommand))
  );
}
