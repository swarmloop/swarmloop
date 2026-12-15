import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { PhaseTimes } from '../core/output/phase-times';
import type { ViewPart } from '../contract/views/live';
import type { OverviewRange, OverviewView } from '../contract/views/overview/period';
import { meterDatabase, type SqliteMeter } from '../api/sqlite-meter.spec-helpers';
import { BEFORE_FIGURES } from './page-load-before.spec-helpers';
import { connect, newSocket, pass, stopOverview } from './live-clients.spec-helpers';
import {
  BACKLOG,
  chatMessage,
  editTask,
  finishRun,
  pauseBacklog,
  plannerTurn,
  recordDecision,
  stepSubtask,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
import type { LivePages, PageName } from './live-pages.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { shownBacklogs } from './shown-backlog.spec-helpers';
import { shownRuns } from './shown-runs.spec-helpers';
import { shownStats, TZ } from './shown-views.spec-helpers';
import type { TestApp } from './test-app';

/** What one first load read: the characters of its answers, the real milliseconds it took and what the database returned for it. */
export interface FirstLoad {
  bytes: number;
  ms: number;
  statements: number;
  characters: number;
}

export type LoadName = 'backlog page' | 'backlogs list' | 'overview' | 'run list active' | 'run list all' | 'stats';

/** What the publisher did for one live update: the real milliseconds of each phase it timed and of all of them together. */
export interface UpdateFigures {
  name: string;
  ms: number;
  phases: Record<string, number>;
  statements: number;
  characters: number;
}

/** The meter of the database, installed before the first query. */
export function meterOf(app: TestApp): SqliteMeter {
  return meterDatabase(app.app.get(DataSource));
}

/**
 * The live clock of a spec: every timer is fake from before the app boots, so the Overview's answer every 60 seconds runs
 * inside a fake hour, and time and performance stay real so a phase is timed in real milliseconds.
 */
export function fakeHour(): void {
  jest.useFakeTimers({
    doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate'],
  });
}

async function load(meter: SqliteMeter, read: () => Promise<number>): Promise<FirstLoad> {
  const began = performance.now();
  const { result, statements, characters } = await meter.measure(read);
  return { bytes: result, ms: performance.now() - began, statements, characters };
}

/** The first answer the Overview's socket sends for the range all. */
async function overviewBytes(app: TestApp, sockets: Socket[]): Promise<number> {
  const socket = await newSocket(app, sockets);
  await connect(socket);
  const answered = new Promise<number>((resolve) =>
    socket.once('overview', (entry: { range: OverviewRange; part: ViewPart<OverviewView> }) =>
      resolve(Buffer.byteLength(JSON.stringify(entry))),
    ),
  );
  socket.emit('overview', { range: 'all', tz: TZ });
  const bytes = await answered;
  // The load is over: the server forgets this socket's watch, so the pages that open next start their own.
  await stopOverview(socket);
  return bytes;
}

/** The first load of each page: its bytes and real time, with nothing else running. */
export async function firstLoads(
  app: TestApp,
  meter: SqliteMeter,
  sockets: Socket[],
): Promise<Record<LoadName, FirstLoad>> {
  const measured = (read: (reads: RouteReads) => Promise<unknown>) => async () => {
    const reads = new RouteReads(app);
    await read(reads);
    return reads.bytes;
  };
  return {
    'backlog page': await load(
      meter,
      measured((reads) =>
        Promise.all([reads.json(`/backlogs/${BACKLOG}`), reads.json(`/backlogs/${BACKLOG}/messages`)]),
      ),
    ),
    'backlogs list': await load(
      meter,
      measured((reads) => shownBacklogs(reads)),
    ),
    overview: await load(meter, () => overviewBytes(app, sockets)),
    'run list active': await load(
      meter,
      measured((reads) => shownRuns(reads, 'active')),
    ),
    'run list all': await load(
      meter,
      measured((reads) => shownRuns(reads, 'all')),
    ),
    stats: await load(
      meter,
      measured((reads) => shownStats(reads)),
    ),
  };
}

/**
 * Times the phases the publisher names in each live update with real milliseconds; the publisher's own PhaseTimes use the
 * app's clock, which a spec holds still. The spy is the only thing installed; no product code or log text is read.
 */
export class UpdateTimes {
  private readonly phases: { name: string; began: number; ended: number }[] = [];

  constructor(private readonly meter: SqliteMeter) {
    const real: PhaseTimes['time'] = Reflect.get(PhaseTimes.prototype, 'time');
    const phases = this.phases;
    jest.spyOn(PhaseTimes.prototype, 'time').mockImplementation(async function <T>(
      this: PhaseTimes,
      name: string,
      work: () => Promise<T>,
    ) {
      const began = performance.now();
      try {
        return await real.call(this, name, work);
      } finally {
        phases.push({ name, began, ended: performance.now() });
      }
    });
  }

  /** Runs one live update (the batch after a change) and returns what it took. */
  async update(name: string): Promise<UpdateFigures> {
    this.phases.length = 0;
    const { statements, characters } = await this.meter.measure(() => pass());
    const phases: Record<string, number> = {};
    for (const phase of this.phases) phases[phase.name] = (phases[phase.name] ?? 0) + (phase.ended - phase.began);
    // Phases that run inside another are counted once in the total.
    const outer = this.phases.filter(
      (phase) =>
        !this.phases.some(
          (other) =>
            other !== phase &&
            other.began <= phase.began &&
            phase.ended <= other.ended &&
            (other.began < phase.began || phase.ended < other.ended),
        ),
    );
    const ms = outer.reduce((sum, phase) => sum + (phase.ended - phase.began), 0);
    return { name, ms, phases, statements, characters };
  }
}

const MINUTE = 60_000;

/** The minutes of the fake hour at which a person or the flow changes something; each change calls `settled` after each write. */
function hourlyChanges(
  app: TestApp,
  scenario: Scenario,
  pages: LivePages,
): [number, string, (settled: () => Promise<unknown>) => Promise<void>][] {
  const once = (change: () => Promise<void>) => async (settled: () => Promise<unknown>) => {
    await change();
    await settled();
  };
  return [
    [5, 'task edit', once(async () => pages.answered(await editTask(app)))],
    [10, 'pause', once(async () => pages.answered(await pauseBacklog(app)))],
    [15, 'decision', once(async () => pages.answered(await recordDecision(app)))],
    [20, 'chat message', once(async () => pages.answered(await chatMessage(app)))],
    [25, 'planner turn', once(() => plannerTurn(app, scenario))],
    [30, 'subtask step', once(() => stepSubtask(app, 'code-review'))],
    [35, 'run done', (settled) => finishRun(app, scenario, settled)],
  ];
}

/**
 * One fake hour of the scenario: the changes of the scenario spread over it, and the Overview's answer every 60 seconds.
 * Returns, for each open page, the characters of the socket messages it received plus the reads it made on them, and
 * the figures of each live update.
 */
export async function hourOfChanges(
  app: TestApp,
  scenario: Scenario,
  pages: LivePages,
  times: UpdateTimes,
): Promise<{ bytes: Record<PageName, number>; updates: UpdateFigures[] }> {
  pages.resetBytes();
  const updates: UpdateFigures[] = [];
  const changes = hourlyChanges(app, scenario, pages);
  for (let minute = 1; minute <= 60; minute++) {
    await jest.advanceTimersByTimeAsync(MINUTE);
    await pass();
    for (const [at, name, change] of changes) {
      if (at === minute) await change(async () => updates.push(await times.update(name)));
    }
    await pages.settle();
  }
  return { bytes: pages.bytes(), updates };
}

const BEFORE_LOADS: Record<LoadName, { bytes: number; ms: number }> = BEFORE_FIGURES.loads;
const BEFORE_HOUR: Record<PageName, number> = BEFORE_FIGURES.hourBytes;

function row(cells: (string | number)[]): string {
  return cells.map((cell, index) => (index === 0 ? String(cell).padEnd(34) : String(cell).padStart(20))).join('');
}

/** The absolute difference and the percentage of one figure; 'n/a' when there was nothing before. */
function change(before: number, after: number, digits: number): string {
  if (before === 0) return 'n/a';
  const sign = after >= before ? '+' : '';
  return `${sign}${(after - before).toFixed(digits)} (${sign}${(((after - before) / before) * 100).toFixed(1)}%)`;
}

function figureRow(name: string, before: number, after: number, digits: number): string {
  return row([name, before.toFixed(digits), after.toFixed(digits), change(before, after, digits)]);
}

/** The ms of each live update by change name; a change that ran several times under one name counts as their sum. */
function updateMs(updates: UpdateFigures[]): Map<string, number> {
  const total = new Map<string, number>();
  for (const update of updates) total.set(update.name, (total.get(update.name) ?? 0) + update.ms);
  return total;
}

/** The pages whose bytes over the fake hour are larger than before. */
export function grownHourBytes(hour: { bytes: Record<PageName, number> }): string[] {
  return Object.entries(hour.bytes)
    .filter(([name, bytes]) => bytes > BEFORE_HOUR[name as PageName])
    .map(([name]) => name);
}

/** Writes before, after and the change of every figure as one readable table to stdout. */
export function printNumbers(
  loads: Record<LoadName, FirstLoad>,
  hour: { bytes: Record<PageName, number>; updates: UpdateFigures[] },
): void {
  const lines = ['', 'Before and after', row(['figure', 'before', 'after', 'change'])];
  for (const [name, figure] of Object.entries(loads)) {
    const before = BEFORE_LOADS[name as LoadName];
    lines.push(figureRow(`first load bytes: ${name}`, before.bytes, figure.bytes, 0));
    lines.push(figureRow(`first load ms: ${name}`, before.ms, figure.ms, 1));
  }
  for (const [name, bytes] of Object.entries(hour.bytes)) {
    lines.push(figureRow(`fake hour bytes: ${name}`, BEFORE_HOUR[name as PageName], bytes, 0));
  }
  for (const [name, ms] of updateMs(hour.updates)) {
    const before = BEFORE_FIGURES.updateMs[name as keyof typeof BEFORE_FIGURES.updateMs];
    lines.push(
      before === undefined
        ? row([`live update ms: ${name}`, 'n/a', ms.toFixed(1), 'n/a'])
        : figureRow(`live update ms: ${name}`, before, ms, 1),
    );
  }
  lines.push(
    '',
    'Not measured here',
    'Runs page as its own route: not measured; the figure above for "run list all" is the run list read that the Runs page makes.',
    "Server time per live update from its log line: not measured; the log line is written by the running server, so it can be read only after deploy. The publisher's own phase time per update above is the figure measured here.",
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}
