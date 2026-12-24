import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { INestApplicationContext } from '@nestjs/common';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { StatsReport } from '../api/stats/report';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { etaPhase } from '../contract/views/eta';
import { runTaskStatus } from '../contract/steps/subtask';
import { waitOf, waitOrFail } from '../contract/states/waits';
import { taskRunState } from '../steps/shared/subtasks/task-run-state';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON, type RunOutcome, type RunState } from '../contract/states/run-state';
import { NEEDS_PERSON } from '../contract/commands/run-actions';
import { CommandRepository } from '../history/commands/command.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { FigureReads } from '../history/kept-figures/figure-reads';
import { RunRepository } from '../history/runs/run.repository';
import { StatsRepository } from '../history/stats/stats.repository';
import { recoveringSince, storedState, writeRunState, type RunStateChange } from '../history/run-state';
import { backlogHarness } from '../pipeline/backlog/main/backlog.spec-helpers';
import { MergeWatch } from '../pipeline/merges/merge-watch';
import { RunRemoval } from '../history/runs/run-removal';
import { RunRetention } from '../pipeline/housekeeping/run-retention';
import { EventRepository } from '../history/documents/event.repository';
import { renderMergeRequest } from '../steps/merge-request/record';
import { seededBoot } from '../api/runs-boot.spec-helpers';

/** What each reader of a run's state says about one run. */
interface Readings {
  column: { state: RunState; code: string | undefined };
  flow: { state: RunState; code: string | undefined; actions: string[] };
  list: { state: RunState; code: string | undefined };
  recovering: boolean;
  /** The status a task shows for this run's state, and whether the phase of its estimate is a person. */
  task: string;
  phase: string;
  /** Merged and closed runs the stats count, and whether retention frees the run's workspace at once. */
  stats: { merged: number; closed: number };
  freed: boolean;
}

interface Setup {
  change: RunStateChange;
  /** A document the facts read: its kind and body. */
  document?: [string, string];
  attemptsReview?: number;
}

/** The status a writer stores for a run that stops on `code`. */
function endStatus(code: string): string {
  if (code === REASON.stopped) return 'stopped';
  return code === REASON.skipped ? 'done' : waitOrFail(code).status;
}

let app: INestApplicationContext;
let counter = 0;

beforeEach(async () => {
  app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-agreement-')));
});

afterEach(async () => {
  await app.close();
});

/** Writes the run the way a step does and reads it through every reader. */
async function readings(setup: Setup): Promise<Readings> {
  const key = `proj-agree-${(counter += 1)}`;
  const runs = app.get(RunRepository);
  const run = await runs.begin(key, setup.change.currentStep ?? 'implement');
  writeRunState(run, setup.change);
  run.attemptsReview = setup.attemptsReview ?? 0;
  await storeRun(runs, run);
  if (setup.document) await app.get(DocumentRepository).putDocument(run, ...setup.document);
  runs.notify(key);
  const stored = (await runs.findRun(key))!;
  const flow = await app.get(RunQueriesService).flow(key);
  const { view } = await app.get(RunListRows).read();
  const row = view.runs.find((item) => item.key === key)!;
  const column = storedState(stored);
  const stats = await new StatsReport(app.get(FigureReads), app.get(StatsRepository), app.get(Clock)).report({
    days: 0,
    tz: 0,
  });
  const retention = new RunRetention(
    runs,
    { remove: async () => undefined, removeLeftTmp: async () => undefined } as never,
    app.get(AppConfig),
    app.get(Clock),
    app.get(CommandRepository),
    app.get(RunRemoval),
  );
  return {
    column: { state: column.state, code: column.reason?.code },
    flow: { state: flow.state, code: flow.stateReason?.code, actions: flow.actions },
    list: { state: row.state, code: row.stateReason?.code },
    recovering: recoveringSince(stored) !== null,
    task: runTaskStatus(taskRunState(stored)),
    phase: etaPhase(column.state, column.reason),
    stats: { merged: stats.totals.merged, closed: stats.totals.closed },
    freed: (await retention.apply(0)).includes(key),
  };
}

/**
 * The phase of a run stopped on `code`: a stop is a person's, a failed run and a wait its planner holds are held by the
 * planner, and a part blocked on its children moves by itself.
 */
function phaseOfStop(code: string): string {
  if (code === REASON.stopped) return 'person';
  const on = waitOf(code)?.on;
  if (on === undefined || on === 'planner') return 'held';
  return on === 'run' ? 'working' : 'person';
}

/** Every reader gives the state and the reason code of the column. */
function expectAgreement(read: Readings, state: RunState, code?: string, outcome?: RunOutcome): void {
  expect(read.column).toEqual({ state, code });
  expect(read.flow).toMatchObject({ state, code });
  expect(read.list).toEqual({ state, code });
  const ended = outcome === 'merged' || outcome === 'closed';
  expect(read.stats).toEqual({ merged: outcome === 'merged' ? 1 : 0, closed: outcome === 'closed' ? 1 : 0 });
  expect(read.freed).toBe(ended);
}

describe('every reader of a run state agrees with the stored state', () => {
  it('shows open questions as waiting for a person', async () => {
    const read = await readings({
      change: { status: 'waiting', currentStep: 'research' },
      document: ['questions', '- Which field?\n'],
    });
    expectAgreement(read, 'waiting', 'NEEDS_ANSWERS');
    expect(read.flow.actions).toContain('answer');
    expect(read.phase).toBe('person');
    expect(read.task).toBe('running');
  });

  it('shows a run sent back to implement as waiting and returned', async () => {
    const read = await readings({ change: { status: 'waiting', currentStep: 'implement' }, attemptsReview: 1 });
    expectAgreement(read, 'waiting', REASON.returned);
  });

  it.each(Object.keys(NEEDS_PERSON).filter((code) => code !== 'NEEDS_ANSWERS'))(
    'shows a run stopped on %s with the phase of its wait, whichever reader asks',
    async (code) => {
      const read = await readings({
        change: { status: endStatus(code), currentStep: 'implement', reason: { code, message: code } },
      });
      expect(read.flow.state).toBe(read.column.state);
      expect(read.list).toEqual(read.column);
      expect(read.flow.code).toBe(read.column.code);
      const wait = waitOf(code);
      expect(read.column).toEqual({ state: code === REASON.stopped ? 'stopped' : wait ? 'waiting' : 'failed', code });
      expect(read.phase).toBe(phaseOfStop(code));
      // A wait on something outside ends by itself: the part is not blocked by it.
      expect(read.task).toBe(wait?.on === 'outside' || code === REASON.stalled ? 'running' : 'blocked');
    },
  );

  it('keeps the code a run stored when its error says another', async () => {
    const read = await readings({
      change: {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'spend limit' },
      },
      document: ['error', 'code-review does not fit\n'],
    });
    expectAgreement(read, 'waiting', ERROR_CODES.SPEND_LIMIT);
  });

  it('shows a run whose merge request merged as done, merged', async () => {
    const read = await readings({
      change: {
        status: 'done',
        currentStep: 'done',
        doneAt: app.get(Clock).iso(),
        merge: { merged: { demo: { sha: 'abc', by: null, at: 'x', url: null } } },
      },
    });
    expectAgreement(read, 'done', undefined, 'merged');
    expect(read.task).toBe('merged');
  });

  it('shows a run that waits for the container of a dead owner as working with the reason recovering', async () => {
    const since = '2026-01-01T00:00:00.000Z';
    const read = await readings({
      change: {
        status: 'running',
        currentStep: 'implement',
        reason: { code: REASON.recovering, message: since },
        facts: { recovering: true },
      },
    });
    // The run page and the list show a recovering run as working with no reason; the column says why.
    expect(read.column).toEqual({ state: 'working', code: REASON.recovering });
    expect(read.flow).toMatchObject({ state: 'working', code: undefined, actions: ['stop', 'replay'] });
    expect(read.list).toEqual({ state: 'working', code: undefined });
    expect(read.recovering).toBe(true);
  });

  it('tells the merge watch the state the column holds when a stopped run ends on the host', async () => {
    const runs = app.get(RunRepository);
    const run = await runs.begin('proj-agree-watch', 'plan');
    writeRunState(run, {
      status: 'stopped',
      currentStep: 'plan',
      reason: { code: REASON.stopped, message: 'Stopped by request.' },
    });
    run.codeHost = 'github';
    await storeRun(runs, run);
    const request = {
      project: 'acme/demo',
      iid: 1,
      url: 'https://github.com/acme/demo/pull/1',
      draft: false,
      summary: '',
    };
    await app.get(DocumentRepository).putDocument(run, 'merge_request', renderMergeRequest([request]));
    expect(storedState((await runs.findRun(run.key))!).state).toBe('stopped');
    const lookup = {
      state: async () => ({ state: 'merged', sha: 'abc', by: null, at: '2026-05-01T10:00:00Z' }),
      label: () => 'GitHub',
    };
    const events = app.get(EventRepository);
    await new MergeWatch(runs, app.get(DocumentRepository), events, lookup as never, app.get(Clock)).run();
    const [line] = await events.listLoops(run.id);
    expect(line.reason).toBe('The merge request was merged on GitHub while the run was stopped; the run is done.');
    expect(storedState((await runs.findRun(run.key))!)).toMatchObject({ state: 'done', outcome: 'merged' });
  });
});

describe('the backlog observer agrees with the stored state', () => {
  const cases: [string, RunStateChange][] = [
    [
      'a waiting run',
      { status: 'waiting', reason: { code: ERROR_CODES.GIT_AUTH, message: 'the git login was refused' } },
    ],
    [
      'a run that a planner passed on to a person',
      { status: 'waiting', reason: { code: REASON.passedOn, message: 'the branch was refused' } },
    ],
    ['a stopped run', { status: 'stopped', reason: { code: REASON.stopped, message: 'Stopped by request.' } }],
  ];

  it.each(cases)('writes run-needs-person with the state and reason of the column for %s', async (_name, change) => {
    const h = await backlogHarness();
    try {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.moveRun('a-1', change);
      await h.tick();
      await h.tick();
      const run = (await h.db.app.get(RunRepository).findRun('a-1'))!;
      const events = (await h.backlogs.events(id, 100)).filter((event) => event.kind === 'run-needs-person');
      expect(events).toHaveLength(1);
      expect(events[0].facts).toMatchObject({
        state: storedState(run).state,
        reason: storedState(run).reason?.message,
      });
    } finally {
      await h.scheduler().onModuleDestroy();
      await h.db.close();
    }
  });
});
