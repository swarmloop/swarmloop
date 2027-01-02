import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../api/database-meter.spec-helpers';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import type { BacklogFiguresView } from '../contract/backlog/figures';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../history/documents/document.repository';
import { EventRepository } from '../history/documents/event.repository';
import { fillKeptFigures } from '../history/migrations/postgres/kept-figures-fill';
import { TurnPlacedFigures1801300000000 } from '../history/migrations/postgres/1801300000000-turn-placed-figures';
import { ReturnKinds1801400000000 } from '../history/migrations/postgres/1801400000000-return-kinds';
import { ShareCounts1801500000000 } from '../history/migrations/postgres/1801500000000-share-counts';
import { CountedAgentVisits1801600000000 } from '../history/migrations/postgres/1801600000000-counted-agent-visits';
import { KeptMedians1802100000000 } from '../history/migrations/postgres/1802100000000-kept-medians';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { readOutcome } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { LIMIT_VISIT } from '../history/visits/visit-insert';
import { VisitRepository } from '../history/visits/visit.repository';
import { RequirementsCatchUp } from '../pipeline/housekeeping/requirements-catch-up';
import { mergeRequirements } from '../steps/shared/publishing/merge-outcome';
import { connect, fakeBatchTimer, newSocket, pass, watch } from './live-clients.spec-helpers';
import {
  buildScenario,
  DONE_RUN,
  EPIC,
  FAILED_RUN,
  RUNNING_RUN,
  SUBTASK,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { addFigureHistory, addRecordedHistory, expectRecorded, readFigureRoutes } from './recorded-routes.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const DECEMBER = Date.UTC(2026, 11, 1);
const FIGURES_TZ = 60;
const LAUNCHED = '2026-11-30T19:00:00.000Z';

/** The columns that say where a figure is kept, not what the figure is. */
const SPLIT_COLUMNS = new Set([
  'at',
  'backlog_id',
  'milestone_id',
  'step',
  'runtime',
  'model',
  'effort',
  'scope',
  'chat_id',
]);

type Kept = Record<string, unknown>;

/** A kept value as a person compares it: numbers cast, money rounded to micro-dollars, zero keys of a count map dropped. */
function normalized(value: unknown): unknown {
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return normalized(Number(value));
  if (typeof value === 'number') return Math.round(value * 1e6) / 1e6;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, normalized(item)] as const);
    return Object.fromEntries(entries.filter(([, item]) => item !== 0));
  }
  return value;
}

/** Whether a kept value holds a figure: a number but zero, a count in a map, or a text. */
function holdsFigure(value: unknown): boolean {
  if (value === null || value === 0 || value === '') return false;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

/** The kept rows of a table, in the order of their split, with the rows that hold no figure left out: a take-back leaves zero rows that a fill never makes. */
async function keptRows(data: DataSource, table: string, order: string[]): Promise<Kept[]> {
  const found = await data.query<Kept[]>(`SELECT * FROM ${table}`);
  const rows = found
    .map(({ id: _id, ...row }) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalized(value)])),
    )
    .filter((row) => Object.entries(row).some(([key, value]) => !SPLIT_COLUMNS.has(key) && holdsFigure(value)));
  const text = (row: Kept) => JSON.stringify(order.map((column) => row[column] ?? null));
  return rows.sort((a, b) => text(a).localeCompare(text(b)));
}

/** Every kept column and table, as the writers left them. */
async function keptFigures(data: DataSource) {
  const rows = async (sql: string): Promise<Kept[]> =>
    (await data.query<Kept[]>(sql)).map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalized(value)])),
    );
  return {
    quarters: await keptRows(data, 'figure_quarters', [
      'at',
      'backlog_id',
      'milestone_id',
      'step',
      'runtime',
      'model',
      'effort',
    ]),
    totals: await keptRows(data, 'figure_totals', ['scope']),
    runs: await rows(
      `SELECT key, subtasks_usd, subtasks_tokens, subtasks_returns, subtasks_active_ms, shell_edits, active_parts, runtimes,
         requirements_met, requirements_total FROM runs ORDER BY key`,
    ),
    turns: await rows(
      `SELECT turn_key, placed_usd, placed_tokens_in, placed_tokens_out FROM backlog_turns ORDER BY turn_key`,
    ),
  };
}

/** Clears the kept figures, as an install had them before any writer kept them. */
async function clearKeptFigures(data: DataSource): Promise<void> {
  await data.query('DELETE FROM figure_quarters');
  await data.query('DELETE FROM figure_totals');
  await data.query(
    `UPDATE runs SET subtasks_usd = 0, subtasks_tokens = 0, subtasks_returns = 0, subtasks_active_ms = 0, shell_edits = 0,
       active_parts = NULL, runtimes = '[]', requirements_met = NULL, requirements_total = NULL`,
  );
  await data.query('UPDATE backlog_turns SET placed_usd = 0, placed_tokens_in = 0, placed_tokens_out = 0');
  await data.query(`DELETE FROM server_settings WHERE key = 'requirementsCatchUp'`);
}

/** Runs every fill, in the order the migrations run them, and the requirements catch-up. */
async function fillFromRows(app: TestApp): Promise<void> {
  const data = app.app.get(DataSource);
  await data.transaction(fillKeptFigures);
  for (const migration of [
    new TurnPlacedFigures1801300000000(),
    new ReturnKinds1801400000000(),
    new ShareCounts1801500000000(),
    new CountedAgentVisits1801600000000(),
    new KeptMedians1802100000000(),
  ]) {
    const runner = data.createQueryRunner();
    try {
      await migration.up(runner);
    } finally {
      await runner.release();
    }
  }
  await app.app.get(RequirementsCatchUp).run();
}

/** A launch that ended on a provider limit, with the call it spent, when it spent one. */
async function limitedLaunch(app: TestApp, key: string, agent: { usd: number } | null): Promise<void> {
  const run = (await app.app.get(RunRepository).findRun(key))!;
  const callIds = agent
    ? [await seedCall(app.app.get(AgentCallRepository), { runKey: key, ...agent, input: 100, output: 10 })]
    : [];
  const idle = agent ? {} : { model: null, tokensIn: 0, tokensOut: 0, usd: 0 };
  await app.app.get(VisitRepository).finishVisit(run, {
    ...repositoryVisit(),
    ...idle,
    ...LIMIT_VISIT,
    step: 'implement',
    runtime: 'claude',
    startedAt: LAUNCHED,
    finishedAt: LAUNCHED,
    document: null,
    callIds,
  });
}

/** The epic merges with the requirements its review marked, as the merge watch writes it. */
async function mergeEpic(app: TestApp): Promise<void> {
  const epic = (await app.app.get(RunRepository).findRun(EPIC))!;
  const documents = app.app.get(DocumentRepository);
  const requirements = ['E1', 'E2', 'E3', 'E4'].map((id) => ({ id, text: `Requirement ${id}` }));
  await documents.putDocument(epic, 'requirement_list', JSON.stringify(requirements));
  const marks = ['met', 'partial', 'missing', 'met'].map((status, at) => ({
    id: `E${at + 1}`,
    status,
    note: 'Marked.',
  }));
  await documents.putDocument(
    epic,
    'review_requirements_result',
    JSON.stringify({ decision: 'ok', review: 'Two of four are met.', summary: [], requirements: marks }),
  );
  const at = LAUNCHED;
  await app.app.get(RunRepository).release(epic, {
    status: 'done',
    doneAt: at,
    merge: { merged: { 'acme/demo': { sha: 'abc', by: null, at, url: null } } },
    requirements: (await mergeRequirements(documents, epic.id)) ?? undefined,
  });
}

/**
 * The scenario stores the merged task PROJ-801 done before its calls are logged, and a merge adds the spend its run has
 * when it merges. This takes the merge back through the release write and gives the merge again, to run once the
 * calls are logged.
 */
async function reopenMergedTask(app: TestApp): Promise<() => Promise<unknown>> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(DONE_RUN))!;
  const { doneAt, mergeOutcome } = run;
  await runs.release(run, { status: 'running', currentStep: run.currentStep });
  return () =>
    runs.release(run, {
      status: 'done',
      doneAt: doneAt ?? undefined,
      merge: readOutcome(mergeOutcome) ?? undefined,
    });
}

describe('the kept figures', () => {
  let app: TestApp;
  let scenario: Scenario;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    scenario = await buildScenario(app);
    await app.settled();
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  it('answers every figure route as the golden files record it', async () => {
    await addRecordedHistory(app);
    await addFigureHistory(app, scenario);
    app.clock.advance(DECEMBER - app.clock.now());

    const answers = await readFigureRoutes(app);

    expect(Object.keys(answers)).toHaveLength(11);
    for (const [name, answer] of Object.entries(answers)) expectRecorded(`route.${name}`, answer);
  });

  it('reads no quarter row for the figures watch, on its first read or a later one, and gives the same figures', async () => {
    await addRecordedHistory(app);
    await addFigureHistory(app, scenario);
    app.clock.advance(DECEMBER - app.clock.now());
    const meter = meterDatabase(app.app.get(DataSource));
    const quarters = (sources: string[]) => sources.filter((source) => /\bfigure_quarters\b/.test(source));
    const reads = new RouteReads(app);
    const read = () => reads.json<BacklogFiguresView>(`/backlog-figures?tz=${FIGURES_TZ}`);
    const whole = (message: unknown) => (message as { part: { view: BacklogFiguresView } }).part.view;
    const first = await read();
    const heard: unknown[] = [];

    const watcher = await newSocket(app, sockets);
    await connect(watcher);
    watcher.on('figures', (message) => heard.push(message));
    const opened = await meter.measure(() => watch(watcher, 'figures', { tz: FIGURES_TZ }));
    expect(whole(opened.result)).toEqual(first);

    const subtask = (await app.app.get(RunRepository).findRun(SUBTASK))!;
    await app.app.get(EventRepository).recordLoop(subtask, 'review', 1, 'code');
    await app.settled();
    const later = await meter.measure(() => pass());
    const second = await read();

    const joiner = await newSocket(app, sockets);
    await connect(joiner);
    const joined = await meter.measure(() => watch(joiner, 'figures', { tz: FIGURES_TZ }));
    expect(quarters(opened.sources)).toEqual([]);
    expect(quarters(later.sources)).toEqual([]);
    expect(quarters(joined.sources)).toEqual([]);
    expect(heard).toHaveLength(2);
    expect(whole(joined.result)).toEqual(second);
    expect(second).not.toEqual(first);
  });

  it('keeps what the writers keep, so that every fill from the stored rows makes the same figures', async () => {
    const mergeAgain = await reopenMergedTask(app);
    await addRecordedHistory(app);
    await mergeAgain();
    await addFigureHistory(app, scenario);
    await limitedLaunch(app, RUNNING_RUN, { usd: 0.5 });
    await limitedLaunch(app, RUNNING_RUN, null);
    await limitedLaunch(app, FAILED_RUN, { usd: 0.25 });
    await mergeEpic(app);
    await app.app.get(RunCommandsService).remove(FAILED_RUN);
    await app.settled();
    const data = app.app.get(DataSource);
    const written = await keptFigures(data);

    await clearKeptFigures(data);
    await fillFromRows(app);

    expect(await keptFigures(data)).toEqual(written);
    expect(written.quarters.length).toBeGreaterThan(5);
    expect(written.totals.length).toBeGreaterThan(2);
  });
});
