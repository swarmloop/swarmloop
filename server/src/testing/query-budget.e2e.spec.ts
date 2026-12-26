import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { DocumentEntity } from '../history/entities';
import { latestNonEmptyOfKind } from '../history/documents/latest-document';
import { RunRepository } from '../history/runs/run.repository';
import { passRegister } from '../core/runtime/pass-register';
import { LivePush } from '../api/overview/live-push';
import { StatsPush } from '../api/stats/push';
import { BacklogFacts } from '../api/overview/scopes/backlog-facts';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { LiveWatches } from '../live/watch-registry';
import { DONE_RUN, RUNNING_RUN } from './live-pages-scenario.spec-helpers';
import { OVERVIEW_TZ, requestsOf, seedChecksHistory, watchQueriesOf } from './query-budget-operations.spec-helpers';
import { HISTORY_RUN, seedBudgetDatabase, type BudgetSize } from './query-budget.spec-helpers';
import { countQueries, plannedStatements } from './query-count.spec-helpers';
import { inOperation, onOperationEnd, type OperationReport } from '../core/runtime/operation';
import { fakeBatchTimer, HeldRunPage } from './live-clients.spec-helpers';
import { LivePages } from './live-pages.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { STOPPED_RUN } from './query-budget-operations.spec-helpers';
import { markTestStart } from './settle-wait';
import { createTestApp } from './test-app';

/** What one statement did on one database: the rows its scans visited and the blocks it read, with the levels its index seeks descended. */
interface Plan {
  visited: number;
  blocks: number;
  descended: number;
}

/** What one operation did on one database. */
interface Measure {
  statements: number;
  rows: number;
  findings: string[];
  /** The tables a plan scans one row after the other (large database only). */
  scans: string[];
  /** The texts of the statements that scan a table. */
  scanned: string[];
  /** The indexes the plans read (large database only). */
  indexes: string[];
  /** The indexes the plan of the statements that work out a median read (large database only). */
  medianIndexes: string[];
  /** What each statement did when it ran, by statement text. */
  plans: Map<string, Plan>;
  /** Whether it counted the merged runs: a statement over the units. */
  countsUnits: boolean;
  /** Whether any statement worked out a median of a range: a statement over the units or over the Stats' runs. */
  readsMedians: boolean;
  /** Whether any statement counted the units over every run: the read with no range and no milestone named. */
  readsEveryRun: boolean;
}

interface Measured {
  measures: Map<string, Measure>;
  /** The plans of two reads that prove the blocks rule both ways, by the name of the read. */
  probes: Map<string, Map<string, Plan>>;
  /** The operations the app has and the spec holds no data for. */
  missing: string[];
  tables: Map<string, number>;
}

const FAKE_OVERVIEW_SOCKET = { id: 'budget-overview', emit: () => undefined };

/** The GET routes of the app, as their route patterns, from the layers of its router. */
function getRoutesOf(app: Awaited<ReturnType<typeof createTestApp>>): string[] {
  const adapter = app.app.getHttpAdapter().getInstance() as {
    router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
  };
  return adapter.router.stack.flatMap((layer) => (layer.route?.methods.get ? [layer.route.path] : []));
}

async function tableCounts(source: DataSource): Promise<Map<string, number>> {
  const names = await source.query<{ table_name: string }[]>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const counts = new Map<string, number>();
  for (const { table_name: name } of names) {
    const [row] = await source.query<{ total: string }[]>(`SELECT COUNT(*) AS total FROM "${name}"`);
    counts.set(name, Number(row.total));
  }
  return counts;
}

function plansOf({ visited, blocks, descended }: Plan): Plan {
  return { visited, blocks, descended };
}

/** Boots an app with the size of history, runs every operation of it once and measures the statements it sent. */
async function measureAll(size: BudgetSize): Promise<Measured> {
  const app = await createTestApp({ fullApi: true });
  try {
    const { calls, scenario } = await seedBudgetDatabase(app, size);
    await seedChecksHistory(app);
    const source = app.app.get(DataSource);
    const measures = new Map<string, Measure>();
    const probes = new Map<string, Map<string, Plan>>();
    const missing: string[] = [];

    const measure = async (name: string, work: () => Promise<unknown>): Promise<void> => {
      await app.settled();
      const counted = await countQueries(app.app, work);
      const planned = (await plannedStatements(app.app, work)).planned;
      const scans = planned.flatMap((one) => one.sequentialScans);
      const scanned = planned
        .filter((one) => one.sequentialScans.length > 0)
        .map((one) => `${one.sequentialScans.join(',')}: ${one.text}`);
      await app.settled();
      measures.set(name, {
        statements: counted.statements,
        rows: counted.rows,
        findings: counted.findings.flatMap((found) =>
          found.findings.map((one) => `${found.operation}: ${one.rule} ${'text' in one ? one.text : ''}`),
        ),
        scans,
        scanned,
        indexes: planned.flatMap((one) => one.indexes),
        medianIndexes: planned.filter((one) => one.text.includes('PERCENTILE_CONT')).flatMap((one) => one.indexes),
        plans: new Map(planned.map((one) => [one.text, plansOf(one)])),
        countsUnits: counted.sources.some((text) => text.includes('unit_values')),
        readsMedians: counted.sources.some((text) => text.includes('PERCENTILE_CONT')),
        readsEveryRun: counted.sources.some((text) => text.includes('in_range AS (SELECT id FROM runs)')),
      });
    };

    const requests = requestsOf({ call: calls[DONE_RUN][0] });
    for (const route of getRoutesOf(app)) {
      const path = requests[route];
      if (path === undefined) {
        missing.push(`GET ${route}`);
        continue;
      }
      const get = async () => {
        await (await fetch(`${app.url}${path}`, { headers: app.auth })).text();
      };
      await get();
      await measure(`GET ${route}`, get);
    }

    const week = requests['/overview'].replace('range=all', 'range=week');
    const getWeek = async () => void (await (await fetch(`${app.url}${week}`, { headers: app.auth })).text());
    await getWeek();
    await measure('GET /overview (a week)', getWeek);
    const statsWeek = requests['/stats'].replace('days=0', 'days=7');
    const getStatsWeek = async () => void (await (await fetch(`${app.url}${statsWeek}`, { headers: app.auth })).text());
    await getStatsWeek();
    await measure('GET /stats (a week)', getStatsWeek);

    const watches = app.app.get(LiveWatches);
    const step = await (await fetch(`${app.url}/runs/${RUNNING_RUN}/steps/implement`, { headers: app.auth })).json();
    const attempt = (step as { visits?: { attemptId: string | null }[] }).visits?.find(
      (visit) => visit.attemptId,
    )?.attemptId;
    const queries = watchQueriesOf({ attempt: attempt ?? 'none' });
    for (const name of watches.names()) {
      if (!(name in queries)) {
        missing.push(`live ${name}`);
        continue;
      }
      let at = 0;
      await measure(`live ${name}`, async () => {
        const id = `budget-${name}-${at++}`;
        watches.connect({ id, login: 'test-admin', emit: () => undefined });
        await watches.watch(id, name, queries[name]);
        watches.forget(id);
      });
    }

    const push = app.app.get(LivePush);
    const view = (await app.app.get(RunListRows).read()).view;
    const spend = () => push.refresh(view, [{ kind: 'run', key: RUNNING_RUN, columns: ['spentUsd'] }], []);
    await push.watch(FAKE_OVERVIEW_SOCKET, { range: 'all', tz: OVERVIEW_TZ }, view);
    await measure('live overview', spend);
    const ended = [{ kind: 'run' as const, key: RUNNING_RUN, columns: ['state', 'doneAt'] }];
    await measure('live overview (all time, a run ended)', () => push.refresh(view, ended, []));
    push.forget(FAKE_OVERVIEW_SOCKET.id);
    await push.watch(FAKE_OVERVIEW_SOCKET, { range: 'week', tz: OVERVIEW_TZ }, view);
    await measure('live overview (a week)', spend);
    const stateOnly = [{ kind: 'run' as const, key: RUNNING_RUN, columns: ['state', 'stateReason'] }];
    await measure('live overview (a state change)', () => push.refresh(view, stateOnly, []));
    const estimate = [{ kind: 'run' as const, key: RUNNING_RUN, columns: ['eta'] }];
    await measure('live overview (an estimate)', () => push.refresh(view, estimate, []));
    const facts = app.app.get(BacklogFacts);
    await facts.reread();
    await measure('held facts (a state change)', () => facts.apply(stateOnly, []));
    await measure('held facts (a run ended)', () => facts.apply(ended, []));
    await measure('held facts (a whole read)', () => facts.reread());
    await measure('live overview (a run ended)', () =>
      push.refresh(view, [{ kind: 'run', key: RUNNING_RUN, columns: ['state', 'doneAt'] }], []),
    );

    // A run that ends, and a run that is taken back, in an accepted milestone: the fixed reads of one in an active milestone.
    const settled = [{ kind: 'run' as const, key: SETTLED_RUN, columns: ['state', 'doneAt'] }];
    const taken = [
      {
        kind: 'removed' as const,
        key: SETTLED_RUN,
        scope: [{ milestoneId: scenario.acceptedMilestoneId, backlogId: scenario.backlogId }],
      },
    ];
    await measure('held facts (a run ended in an accepted milestone)', () => facts.apply(settled, []));
    await measure('held facts (a run taken back in an accepted milestone)', () => facts.apply(taken, []));
    await measure('live overview (a run ended in an accepted milestone)', () => push.refresh(view, settled, []));
    await measure('live overview (a run taken back in an accepted milestone)', () => push.refresh(view, taken, []));

    // The Stats of a week, held by a watching socket: a running run's spend re-sends its table, and only a run that ended reads the medians again.
    const stats = app.app.get(StatsPush);
    await stats.watch({ id: 'budget-stats', emit: () => undefined }, { days: 7, tz: OVERVIEW_TZ });
    const stat = (changes: typeof ended) => () =>
      inOperation({ kind: 'live', name: 'live stats' }, () => stats.refresh(changes, []));
    await measure('live stats (a week)', stat([{ kind: 'run', key: RUNNING_RUN, columns: ['spentUsd'] }]));
    // A run finishes with no done time: the columns its finishing write names are its status, state, step and end time.
    const finished = [
      { kind: 'run' as const, key: RUNNING_RUN, columns: ['status', 'state', 'currentStep', 'endedAt'] },
    ];
    await measure('live stats (a run ended)', stat(finished));
    stats.forget('budget-stats');

    // A pass is counted when it looks at a database it has already worked through: what it found to do is done by the first ones.
    for (const name of passRegister.names()) {
      for (let again = 0; again < 2; again++) {
        await passRegister.run(name);
        // What a pass wakes (the planner of a backlog) finishes before the next look, so the database it leaves is the same on both sizes.
        await app.settled();
      }
      await measure(name, () => passRegister.run(name));
    }
    const plansWhile = async (work: () => Promise<unknown>) =>
      new Map((await plannedStatements(app.app, work)).planned.map((one) => [one.text, plansOf(one)]));
    // A read of a whole index, and a seek: the first fails the blocks rule and the second passes it.
    probes.set(
      'a kind no document has',
      await plansWhile(() => latestNonEmptyOfKind(source.getRepository(DocumentEntity), 'no-such-kind')),
    );
    probes.set('a run by its key', await plansWhile(() => app.app.get(RunRepository).findRun(HISTORY_RUN)));
    return { measures, probes, missing, tables: await tableCounts(source) };
  } finally {
    await app.close();
  }
}

/**
 * The operations that read more rows on the large database, and why: each lists what the person opened. The backlog page
 * and its task names list the tasks of the backlog, the done list the tasks of the accepted milestones, and Stats the
 * runs of the range in a table the person sorts. Every other operation, the Overview, the backlog figures and the live
 * figures included, reads the same rows on both: the database counts, and only counts come back.
 */
const LISTED_ANSWERS: Record<string, string> = {
  'GET /overview/done': 'it lists the tasks of the accepted milestones',
  'GET /backlogs/:name': "the answer is the backlog's task list the person opened",
  'GET /backlogs/:name/task-names': "the answer is the backlog's task list the person opened",
  'GET /stats': 'the answer is the table of the runs of the range, which the person sorts in the page',
  'GET /stats (a week)': 'the answer is the table of the runs of the range, which the person sorts in the page',
  'live stats (a week)': 'the answer is the table of the runs of the range, which the person sorts in the page',
  'live stats (a run ended)': 'the answer is the table of the runs of the range, which the person sorts in the page',
  'live checks':
    'the medians are over the runs finished in the last week, and the history of a large backlog holds more of them',
};

/**
 * The statements of an operation of LISTED_ANSWERS that read what grows by design, the rest of its statements stay under
 * the comparison: the Checks and CI page reads the runs of the week and their check commands and CI jobs, never the
 * tunings or their windows.
 */
const LISTED_READS: Record<string, string[]> = {
  'live checks': ['AND done_at >= $', 'FROM check_commands WHERE run_id = ANY', 'FROM ci_jobs WHERE run_id = ANY'],
};

/** The statements that read a range by design: what a person asks of a week is the runs of that week, which the seed does on one day. */
const RANGE_READS = ['in_range AS', 'tops AS'];

const SET_UP =
  "Set up by a person or by the server's connections, a row for each setting, person, login or checkout; use does not write it.";
const SCENARIO_SHAPE = 'A row for each backlog, milestone or scope of the scenario, which both sizes share.';
const NOT_WRITTEN = 'Nothing writes it now: it keeps what an earlier server wrote, so a live server does not grow it.';

/** The tables that hold as many rows on the large database as on the small one, each with the reason it does not grow. A table not listed here must grow. */
const FIXED_TABLES: Record<string, string> = {
  ...Object.fromEntries(
    ['checkouts', 'connections', 'credential_cooldowns', 'host_apps', 'integration_secrets', 'migrations', 'people']
      .concat(['personal_tokens', 'remote_lists', 'runtime_models', 'server_settings', 'sessions', 'user_settings'])
      .map((table) => [table, SET_UP]),
  ),
  ...Object.fromEntries(
    ['backlogs', 'backlog_milestones', 'backlog_requirements', 'backlog_message_totals', 'figure_totals']
      .concat(['checks_baselines'])
      .concat(['checks_pending_runs'])
      .map((table) => [table, SCENARIO_SHAPE]),
  ),
  chat_spend: NOT_WRITTEN,
};

/** A merged task of the accepted milestone, which the large database holds many of. */
const SETTLED_RUN = 'PROJ-1000';

/** Whether the statement is one the comparison of what statements read leaves out: a read of a range. */
const isExempt = (text: string): boolean => RANGE_READS.some((marker) => text.includes(marker));

/**
 * The statements of `large` that read more than the same statement of `small`, by `more`, as `from -> to`: those of an
 * operation that lists what grows and those that read a range by design are left out.
 */
function statementsReadingMore(
  large: Map<string, Measure>,
  small: Map<string, Measure>,
  more: (big: Plan, little: Plan) => [number, number] | null,
): string[] {
  const found: string[] = [];
  for (const [name, measure] of large) {
    if (name in LISTED_ANSWERS && !(name in LISTED_READS)) continue;
    for (const [text, plan] of measure.plans) {
      const before = small.get(name)?.plans.get(text);
      const listed = LISTED_READS[name]?.some((marker) => text.includes(marker)) ?? false;
      const change = before === undefined || listed || isExempt(text) ? null : more(plan, before);
      if (change) found.push(`${name}: ${change[1]} -> ${change[0]}: ${text.slice(0, 160)}`);
    }
  }
  return found;
}

/** The blocks a statement read, less the levels its seeks descended, and never under 4: what a seek reads besides the height of a tree. */
const FLOOR_BLOCKS = 4;
const TENFOLD = 10;
const blocksBesidesLevels = (plan: Plan): number => Math.max(FLOOR_BLOCKS, plan.blocks - plan.descended);

/** A statement that reads ten times the blocks on the large database that it reads on the small one: a read that grows with what is stored. */
function readsTenfold(big: Plan, little: Plan): [number, number] | null {
  return blocksBesidesLevels(big) >= TENFOLD * blocksBesidesLevels(little)
    ? [blocksBesidesLevels(big), blocksBesidesLevels(little)]
    : null;
}

/** The measures of one live change laid over what is held. */
const CHANGES = [
  'live overview',
  'live overview (all time, a run ended)',
  'live overview (a week)',
  'live overview (a state change)',
  'live overview (an estimate)',
  'live overview (a run ended)',
  'held facts (a state change)',
  'held facts (a run ended)',
  'held facts (a whole read)',
  'held facts (a run ended in an accepted milestone)',
  'held facts (a run taken back in an accepted milestone)',
  'live overview (a run ended in an accepted milestone)',
  'live overview (a run taken back in an accepted milestone)',
  'live stats (a week)',
  'live stats (a run ended)',
];

describe('every operation has a budget that holds on a small and on a large database', () => {
  let small: Measured;
  let large: Measured;

  beforeAll(async () => {
    // The waits of this hook count from here and give up just before the hook's own limit, not from the load of the module.
    markTestStart(280_000);
    small = await measureAll('small');
    large = await measureAll('large');
  }, 300_000);

  it('sends six queries for the Checks and CI page on both, none twice and none over an event or log table', () => {
    for (const { measures } of [small, large]) {
      expect(measures.get('live checks')?.statements).toBe(6);
      expect(measures.get('live checks')?.findings).toEqual([]);
      const read = [...(measures.get('live checks')?.plans.keys() ?? [])].join('\n');
      expect(read).not.toMatch(/FROM (events|loop_events|agent_calls|step_stats|resource_samples)\b/);
    }
  });

  it('has data for every operation the app has', () => {
    expect([...small.missing, ...large.missing]).toEqual([]);
  });

  it('sends the same statements on both, inside its budget and with no repeated or per-item query', () => {
    expect([...large.measures.keys()].sort()).toEqual([...small.measures.keys()].sort());
    for (const [name, measure] of large.measures) {
      expect([name, measure.statements]).toEqual([name, small.measures.get(name)?.statements]);
      expect([name, measure.findings]).toEqual([name, []]);
    }
  });

  it('reads the same rows on both, except the answers that list what grows', () => {
    const differing = [...large.measures]
      .filter(([name, measure]) => measure.rows !== small.measures.get(name)?.rows)
      .map(([name]) => name);
    expect(differing.sort()).toEqual(Object.keys(LISTED_ANSWERS).sort());
  });

  it('counts the merged runs for a range by their indexes, and again only when a run ended', () => {
    for (const { measures } of [small, large]) {
      expect(measures.get('live overview (an estimate)')?.countsUnits).toBe(false);
      expect(measures.get('GET /overview (a week)')?.countsUnits).toBe(true);
      expect(measures.get('live overview')?.countsUnits).toBe(false);
      expect(measures.get('live overview (a week)')?.countsUnits).toBe(false);
      expect(measures.get('live overview (a state change)')?.countsUnits).toBe(false);
      expect(measures.get('held facts (a state change)')?.countsUnits).toBe(false);
      expect(measures.get('live overview (all time, a run ended)')?.countsUnits).toBe(false);
      expect(measures.get('live overview (a run ended)')?.countsUnits).toBe(true);
      // The figures of a milestone and of all time are kept in their totals: a run ended, or a whole read, counts no unit.
      expect(measures.get('held facts (a run ended)')?.countsUnits).toBe(false);
      expect(measures.get('held facts (a whole read)')?.countsUnits).toBe(false);
      // The medians of a range are worked out again only for a run that ended: not for a spend, a state or an estimate.
      for (const name of ['live stats (a week)', 'live overview (a week)', 'live overview (a state change)']) {
        expect([name, measures.get(name)?.readsMedians]).toEqual([name, false]);
      }
      expect(measures.get('live overview (an estimate)')?.readsMedians).toBe(false);
      expect(measures.get('live stats (a run ended)')?.readsMedians).toBe(true);
      // A live change counts the runs of the milestones it moved, never every run; the first answer of a watch reads them whole.
      for (const name of CHANGES) expect([name, measures.get(name)?.readsEveryRun]).toEqual([name, false]);
    }
    const indexes = (name: string) => large.measures.get(name)?.indexes ?? [];
    expect(indexes('GET /overview (a week)')).toEqual(
      expect.arrayContaining(['IDX_runs_done_at', 'IDX_runs_created_at']),
    );
    expect(indexes('GET /stats (a week)')).toContain('IDX_runs_created_at');
    // The median statement of the Stats goes by the index of the top-level runs by when they were created, not over every one.
    expect(large.measures.get('GET /stats (a week)')?.medianIndexes).toContain('IDX_runs_top_created_at');
    // The first start and the last merge of the settled tasks are one seek each, and no read goes by the runs of a state.
    expect(indexes('held facts (a whole read)')).toEqual(
      expect.arrayContaining(['IDX_runs_settled_created', 'IDX_runs_settled_done']),
    );
  });

  it('visits no more rows on the large database than on the small one in any operation, except the answers that list what grows', () => {
    const more = statementsReadingMore(large.measures, small.measures, (big, little) =>
      big.visited > little.visited ? [big.visited, little.visited] : null,
    );
    expect(more).toEqual([]);
  });

  it('reads under ten times the blocks on the large database that it reads on the small one in any operation, besides the levels its seeks descend', () => {
    expect(statementsReadingMore(large.measures, small.measures, readsTenfold)).toEqual([]);
  });

  it('fails the blocks rule for a read of a whole index and passes it for a seek', () => {
    const rule = (name: string) => {
      const measure = (probes: Measured['probes']): Map<string, Measure> =>
        new Map([[name, { plans: probes.get(name) } as Measure]]);
      return statementsReadingMore(measure(large.probes), measure(small.probes), readsTenfold);
    };
    expect(rule('a kind no document has')).toHaveLength(1);
    expect(rule('a run by its key')).toEqual([]);
  });

  it('sends the same reads for a run that ends or is taken back in an accepted milestone as in an active one, on both databases', () => {
    for (const { measures } of [small, large]) {
      const statements = (name: string) => measures.get(name)?.statements;
      const ended = statements('held facts (a run ended)');
      expect(statements('held facts (a run ended in an accepted milestone)')).toBe(ended);
      expect(statements('held facts (a run taken back in an accepted milestone)')).toBe(ended);
      const pushed = statements('live overview (a run ended)');
      expect(statements('live overview (a run ended in an accepted milestone)')).toBe(pushed);
      expect(statements('live overview (a run taken back in an accepted milestone)')).toBe(pushed);
    }
    const total = (measured: Measured, name: string) =>
      [...(measured.measures.get(name)?.plans ?? [])]
        .filter(([text]) => !isExempt(text))
        .reduce((sum, [, plan]) => sum + plan.visited, 0);
    for (const name of CHANGES.filter((one) => one.includes('accepted milestone'))) {
      expect([name, total(large, name) <= total(small, name)]).toEqual([name, true]);
    }
  });

  it('scans no table that grows with the history, on the large database', () => {
    const growing = [...large.tables]
      .filter(([name, count]) => count > (small.tables.get(name) ?? 0))
      .map(([name]) => name);
    // A table grows unless it is listed here with the reason it does not: a new table is checked until someone says why not.
    expect([...large.tables.keys()].filter((name) => !growing.includes(name)).sort()).toEqual(
      Object.keys(FIXED_TABLES).sort(),
    );
    const scanned = [...large.measures].flatMap(([name, measure]) =>
      measure.scans.filter((table) => growing.includes(table)).map((table) => `${name} scans ${table}`),
    );
    expect(scanned).toEqual([]);
  });
});

/** What the stop of a waiting run costs on a database of the size, with a Backlog page, a run page and the Overview open or with none open. */
async function stopCost(size: BudgetSize, pagesOpen: boolean) {
  // The waits count from here, and a test of this file boots two apps one after the other.
  markTestStart(140_000);
  fakeBatchTimer();
  fakeHour();
  const app = await createTestApp({ socket: true });
  const pages = new LivePages(app);
  try {
    await seedBudgetDatabase(app, size);
    if (pagesOpen) {
      await pages.open();
      await new HeldRunPage(app, STOPPED_RUN).open(pages.sockets);
    }
    await pages.settle();
    const ended: OperationReport[] = [];
    let pageStatements = 0;
    const stop = onOperationEnd((report) => {
      if (report.kind === 'status change') ended.push(report);
      if (report.kind === 'live') pageStatements += report.statements.length;
    });
    try {
      const counted = await countQueries(app.app, async () => {
        await app.pipeline.stop(STOPPED_RUN);
        await pages.settle();
      });
      return { counted, ended, ownStatements: counted.statements - pageStatements };
    } finally {
      stop();
    }
  } finally {
    jest.useRealTimers();
    for (const socket of pages.sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  }
}

describe('the stop of a waiting run', () => {
  it('with a Backlog page, a run page and the Overview open, keeps the change and what it causes within 20, each page in its own budget, the same on both', async () => {
    const small = await stopCost('small', true);
    const large = await stopCost('large', true);
    for (const { ended, counted, ownStatements } of [small, large]) {
      expect(ended.map((report) => report.changed)).toEqual([[STOPPED_RUN]]);
      expect(ended[0].statements.length).toBeLessThanOrEqual(20);
      // The change and what it causes outside the answers of the pages: the write, the wait log, the estimate, the batch.
      expect(ownStatements).toBeLessThanOrEqual(20);
      // Each open page answers in its own live operation, judged by its own budget: no finding in any of them.
      expect(counted.findings).toEqual([]);
    }
    expect(large.ended[0].statements.length).toBe(small.ended[0].statements.length);
    expect(large.ownStatements).toBe(small.ownStatements);
    expect(large.counted.statements).toBe(small.counted.statements);
  }, 300_000);

  it('with no page open, sends at most 20 statements in all, with what the change causes, the same on both', async () => {
    const small = await stopCost('small', false);
    const large = await stopCost('large', false);
    for (const { counted } of [small, large]) {
      expect(counted.statements).toBeLessThanOrEqual(20);
      expect(counted.findings).toEqual([]);
    }
    expect(large.counted.statements).toBe(small.counted.statements);
  }, 300_000);
});
