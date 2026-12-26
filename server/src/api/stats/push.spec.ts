import { DataSource } from 'typeorm';
import type { StatsView } from '../../contract/api';
import type { LiveStats, ViewPart } from '../../contract/views/live';
import { applyViewPart } from '../../contract/views/live-parts';
import { emptyChange, type BacklogChange, type LiveChange } from '../../live/change';
import { backgroundWork } from '../../core/runtime/background-work';
import { LiveHub } from '../../live/live.hub';
import { EventRepository } from '../../history/documents/event.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { repositoryDatabase, repositoryVisit } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { StatsRepository } from '../../history/stats/stats.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { meterDatabase } from '../database-meter.spec-helpers';
import { StatsPush, type StatsQuery } from './push';
import { StatsReport } from './report';

type Sent = { socket: string; days: number; part: ViewPart<StatsView> };

const view = (runs: number, people = 0) => ({ totals: { runs }, people }) as unknown as StatsView;
const visit: LiveChange = { kind: 'visit', key: 'run-1', step: 'implement' };
const finished: LiveChange = { kind: 'run', key: 'run-1', columns: ['status', 'spentUsd'] };
const planned: BacklogChange = { ...emptyChange('web'), milestones: [2] };

/** A report that answers the views the spec sets and records the queries it was asked. */
function setup() {
  const sent: Sent[] = [];
  const failures: Array<{ socket: string; days: number; failed: string }> = [];
  const asked: StatsQuery[] = [];
  const state = { next: view(1), failing: false, failDays: -1 };
  const report = {
    report: async (query: StatsQuery) => {
      asked.push(query);
      if (state.failing || query.days === state.failDays) throw new Error('the database is busy');
      return state.next;
    },
  } as unknown as StatsReport;
  const hub = new LiveHub();
  const push = new StatsPush(report, hub);
  const socket = (id: string) => ({
    id,
    emit: (_event: 'stats', entry: LiveStats) =>
      void ('failed' in entry ? failures.push({ socket: id, ...entry }) : sent.push({ socket: id, ...entry })),
  });
  return { push, hub, socket, sent, failures, asked, state };
}

describe('StatsPush', () => {
  it('sends the whole view first, then only the parts that changed for a stored visit', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { days: 7, tz: 0 });
    state.next = view(2, 0);

    await push.refresh([visit], []);

    expect(sent).toEqual([
      { socket: 'a', days: 7, part: { view: view(1) } },
      { socket: 'a', days: 7, part: { changed: { totals: { runs: 2 } }, removed: [] } },
    ]);
    await push.onModuleDestroy();
  });

  it.each<[string, LiveChange[], BacklogChange[]]>([
    ['a stored visit', [visit], []],
    ['a run whose status and figure columns changed', [finished], []],
    ['a loop row', [{ kind: 'loop', key: 'run-1' }], []],
    ['a planner turn cost, a backlog change with milestones', [], [planned]],
  ])('works the view out again for %s', async (_name, changes, backlogChanges) => {
    const { push, socket, asked } = setup();
    await push.watch(socket('a'), { days: 0, tz: 60 });

    await push.refresh(changes, backlogChanges);

    expect(asked).toHaveLength(2);
  });

  it.each<[string, LiveChange[], BacklogChange[]]>([
    ['a document', [{ kind: 'document', key: 'run-1', document: 'plan' }], []],
    ['a label', [{ kind: 'label', key: 'run-1' }], []],
    ['a run column Stats does not show', [{ kind: 'run', key: 'run-1', columns: ['updatedAt'] }], []],
    ['a backlog change without milestones', [], [{ ...emptyChange('web'), tasks: ['task'] }]],
  ])('reads nothing for %s', async (_name, changes, backlogChanges) => {
    const { push, socket, asked, sent, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    state.next = view(9);

    await push.refresh(changes, backlogChanges);

    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing when the answer is the one the socket has', async () => {
    const { push, socket, sent } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });

    await push.refresh([visit], []);

    expect(sent).toHaveLength(1);
  });

  it('sends the whole view again to a socket that asks again, and the new query replaces the old one', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { days: 7, tz: 0 });
    await push.watch(socket('a'), { days: 30, tz: 0 });
    state.next = view(3);

    await push.refresh([visit], []);

    expect(sent.map(({ days, part }) => [days, 'view' in part])).toEqual([
      [7, true],
      [30, true],
      [30, false],
    ]);
    expect(asked.slice(-1)).toEqual([{ days: 30, tz: 0 }]);
  });

  it('answers a socket that was forgotten no more', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    push.forget('a');
    state.next = view(4);

    await push.refresh([visit], []);

    expect(sent).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it('works one report out for two sockets on one query, and one for each other query', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    await push.watch(socket('b'), { days: 0, tz: 0 });
    await push.watch(socket('c'), { days: 0, tz: 60 });
    asked.length = 0;
    state.next = view(5);

    await push.refresh([visit], []);

    expect(asked).toEqual([
      { days: 0, tz: 0 },
      { days: 0, tz: 60 },
    ]);
    expect(sent.slice(-3).map(({ socket: id, part }) => [id, applyViewPart(view(1), part)?.totals])).toEqual([
      ['a', { runs: 5 }],
      ['b', { runs: 5 }],
      ['c', { runs: 5 }],
    ]);
  });

  it('sends nothing to a socket that left while its report was read', async () => {
    const { push, socket, sent } = setup();
    const asking = push.watch(socket('a'), { days: 0, tz: 0 });
    push.forget('a');

    await asking;

    expect(sent).toEqual([]);
  });

  it('logs a report that fails and answers again at the next change', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    state.failing = true;
    await push.refresh([visit], []);
    state.failing = false;
    state.next = view(6);

    await push.refresh([visit], []);

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole', 'changed']);
  });

  it('tells a socket that its report could not be worked out, and sends the whole view when it watches again', async () => {
    const { push, socket, sent, failures, state } = setup();
    state.failing = true;
    await push.watch(socket('a'), { days: 7, tz: 0 });

    expect(failures).toEqual([{ socket: 'a', days: 7, failed: 'the report could not be worked out' }]);
    expect(sent).toEqual([]);

    state.failing = false;
    await push.watch(socket('a'), { days: 7, tz: 0 });

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole']);
  });

  it('tells only the sockets of a query that failed at a change; the other queries still get their answer', async () => {
    const { push, socket, sent, failures, state } = setup();
    await push.watch(socket('a'), { days: 7, tz: 0 });
    await push.watch(socket('b'), { days: 30, tz: 0 });
    state.next = view(5);
    state.failDays = 7;

    await push.refresh([visit], []);

    expect(failures.map(({ socket: id }) => id)).toEqual(['a']);
    expect(sent.map(({ socket: id, part }) => [id, 'view' in part ? 'whole' : 'changed'])).toEqual([
      ['a', 'whole'],
      ['b', 'whole'],
      ['b', 'changed'],
    ]);
  });

  it('works the view out again for a message a person wrote to the planner', async () => {
    const { push, hub, socket, sent, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    state.next = view(7);

    hub.backlog({ backlog: 'web', message: { author: 'person' } as never });
    await push.onModuleDestroy();

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole', 'changed']);
  });

  it('reads nothing for a message of the planner or for backlog items', async () => {
    const { push, hub, socket, asked } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });

    hub.backlog({ backlog: 'web', message: { author: 'planner' } as never });
    hub.backlog({ backlog: 'web', items: {} as never });
    await push.onModuleDestroy();

    expect(asked).toHaveLength(1);
  });

  it('stops listening to the hub when it is destroyed', async () => {
    const { push, hub, socket, asked } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    await push.onModuleDestroy();

    hub.backlog({ backlog: 'web', message: { author: 'person' } as never });
    await push.refresh([], []);

    expect(asked).toHaveLength(1);
  });

  it('shares one pass between the changes that come while a pass waits for the one before it', async () => {
    const { push, socket, asked, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    asked.length = 0;
    state.next = view(8);

    await Promise.all([push.refresh([visit], []), push.refresh([visit], []), push.refresh([visit], [])]);

    expect(asked).toHaveLength(1);
  });

  it('settles when a refresh that nobody awaited has sent its changed part', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { days: 0, tz: 0 });
    state.next = view(9);

    void push.refresh([visit], []);
    await backgroundWork.settled();

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole', 'changed']);
  });

  it('settles only when a refresh queued behind a running pass is done too, and one queued from inside that pass', async () => {
    const { push, socket, sent, state } = setup();
    const watcher = socket('a');
    await push.watch(watcher, { days: 0, tz: 0 });
    // The socket asks again while the second pass sends its part, so a third pass is queued from inside that pass.
    const sendTo = watcher.emit;
    let requested = false;
    watcher.emit = (event, entry) => {
      sendTo(event, entry);
      if (!requested && sent.length === 3) {
        requested = true;
        state.next = view(12);
        void push.refresh([visit], []);
      }
    };
    state.next = view(10);
    void push.refresh([visit], []);
    await Promise.resolve();
    state.next = view(11);
    void push.refresh([visit], []);

    await backgroundWork.settled();

    expect(sent.at(-1)?.part).toEqual({ changed: { totals: { runs: 12 } }, removed: [] });
  });
});

describe('StatsPush over the kept numbers', () => {
  it('answers a watched query from the kept rows once, whatever the number of sockets on it', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const first = await runs.begin('run-1', 'code-review');
      await db.app.get(VisitRepository).finishVisit(first, repositoryVisit());
      await db.app.get(EventRepository).recordLoop(first, 'review', 1, 'review_quality');
      await runs.begin('run-2', 'code-review');
      const report = new StatsReport(db.app.get(FigureReads), db.app.get(StatsRepository), db.clock);
      const push = new StatsPush(report, new LiveHub());
      const sent: Sent[] = [];
      const socket = (id: string) => ({
        id,
        emit: (_event: 'stats', entry: LiveStats) =>
          void ('failed' in entry ? undefined : sent.push({ socket: id, ...entry })),
      });
      const week = { days: 7, tz: 0 };
      const all = { days: 0, tz: 0 };
      await push.watch(socket('a'), week);
      await push.watch(socket('b'), week);
      await push.watch(socket('c'), all);
      const whole = new Map(sent.map(({ socket: id, part }) => [id, 'view' in part ? part.view : undefined]));
      sent.length = 0;
      await runs.begin('run-3', 'code-review');

      const { sources } = await meterDatabase(db.app.get(DataSource)).measure(() => push.refresh([visit], []));

      const reading = (table: string) =>
        sources.filter((source) => new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i').test(source));
      expect(reading('figure_quarters').filter((source) => /ORDER BY at, id/.test(source))).toHaveLength(2);
      for (const table of ['step_stats', 'loop_events', 'agent_exchanges', 'backlog_turns']) {
        expect(reading(table)).toEqual([]);
      }
      const answers = new Map([
        ['a', await report.report(week)],
        ['b', await report.report(week)],
        ['c', await report.report(all)],
      ]);
      expect(answers.get('a')?.totals).toMatchObject({ runs: 3, reviewReturns: 1 });
      expect(sent.map(({ socket: id }) => id).sort()).toEqual(['a', 'b', 'c']);
      for (const { socket: id, part } of sent) {
        expect(applyViewPart(whole.get(id)!, part)).toEqual(answers.get(id));
      }
      await push.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  /** A watched week of Stats over one running run, with the median statements each refresh sends. */
  async function watchedWeek() {
    const db = await repositoryDatabase();
    const data = db.app.get(DataSource);
    await db.app.get(RunRepository).begin('run-1', 'code-review');
    const push = new StatsPush(
      new StatsReport(db.app.get(FigureReads), db.app.get(StatsRepository), db.clock),
      new LiveHub(),
    );
    const sent: Sent[] = [];
    await push.watch(
      {
        id: 'a',
        emit: (_event: 'stats', entry: LiveStats) =>
          void ('failed' in entry ? undefined : sent.push({ socket: 'a', ...entry })),
      },
      { days: 7, tz: 0 },
    );
    return {
      db,
      push,
      write: (sql: string) => data.query(sql),
      /** The statements that work out a median while the push answers `changes`. */
      medianReads: async (changes: LiveChange[]) =>
        (await meterDatabase(data).measure(() => push.refresh(changes, []))).sources.filter((source) =>
          source.includes('PERCENTILE_CONT'),
        ),
      view: () => sent.reduce<StatsView | null>((last, { part }) => applyViewPart(last, part), null),
    };
  }

  it('reads no median for the spend of a running run, and re-sends its changed table row', async () => {
    const week = await watchedWeek();
    try {
      await week.write(`UPDATE runs SET spent_usd = 3 WHERE key = 'run-1'`);

      const reads = await week.medianReads([{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }]);

      expect(reads).toEqual([]);
      expect(week.view()?.runs.map(({ usd }) => usd)).toEqual([3]);
      await week.push.onModuleDestroy();
    } finally {
      await week.db.close();
    }
  });

  it('reads the medians once for a run that finished as the pipeline stores it, with no done time', async () => {
    const week = await watchedWeek();
    try {
      expect(week.view()?.totals.medianDoneMs).toBeNull();
      await week.write(`UPDATE runs SET status = 'done', state = 'done', active_ms = 90000 WHERE key = 'run-1'`);

      const reads = await week.medianReads([
        { kind: 'run', key: 'run-1', columns: ['status', 'state', 'currentStep', 'endedAt'] },
      ]);

      expect(reads).toHaveLength(1);
      expect(week.view()?.totals.medianDoneMs).toBe(90_000);
      await week.push.onModuleDestroy();
    } finally {
      await week.db.close();
    }
  });

  it('reads the medians again for the time a stopped step adds to a run already done, and not for a running one', async () => {
    const week = await watchedWeek();
    try {
      await week.write(`UPDATE runs SET active_ms = 40000 WHERE key = 'run-1'`);
      expect(await week.medianReads([{ kind: 'visit', key: 'run-1', step: 'implement' }])).toEqual([]);
      await week.write(`UPDATE runs SET status = 'done', state = 'done' WHERE key = 'run-1'`);
      await week.medianReads([{ kind: 'run', key: 'run-1', columns: ['status', 'state', 'endedAt'] }]);
      await week.write(`UPDATE runs SET active_ms = 120000 WHERE key = 'run-1'`);

      const reads = await week.medianReads([{ kind: 'visit', key: 'run-1', step: 'implement' }]);

      expect(reads).toHaveLength(1);
      expect(week.view()?.totals.medianDoneMs).toBe(120_000);
      await week.push.onModuleDestroy();
    } finally {
      await week.db.close();
    }
  });
});
