import type { OverviewRange, RunsView } from '../../../contract/api';
import type { QuarterRow, RunFiguresRow } from '../../../history/kept-figures/figure-reads';
import { PLANNER_STEP } from '../../../history/kept-figures/figure-writes';
import { localDay } from '../../done-lately/local-day';
import { localHour } from '../../stats/counting';
import { MICRO } from '../milestones/milestone-sums';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import { NO_BACKLOGS } from '../overview.spec-helpers';
import type { AllTimeFacts } from '../period/facts';
import { OverviewFigures, type FiguresReading } from './overview-figures';

const NOW = Date.parse('2026-11-10T11:30:00.000Z');
const WARSAW = -60;
const VIEW: RunsView = { runs: [] };
const ALL_TIME = {
  firstTry: { merged: 4, firstTry: 2 },
  epics: { epicCount: 0, taskCount: 0, averageEpicUsd: 0, averageTaskUsd: 0 },
  times: { taskMs: null, epicMs: null },
} as unknown as AllTimeFacts;

const merged = (at: string): string => JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at } } });

function run(id: number, key: string, createdAt: string, extra: Partial<RunFiguresRow> = {}): RunFiguresRow {
  return {
    id,
    key,
    parentRunId: null,
    createdAt,
    doneAt: null,
    status: 'running',
    state: 'working',
    mergeOutcome: null,
    planned: 0,
    title: null,
    backlogId: 1,
    milestoneId: 7,
    spentUsd: 0,
    tokens: 0,
    returns: 0,
    activeMs: 0,
    shellEdits: 0,
    runtimes: [],
    requirementsMet: null,
    requirementsTotal: null,
    subtasksUsd: 0,
    subtasksTokens: 0,
    subtasksReturns: 0,
    subtasksActiveMs: 0,
    ...extra,
  };
}

function done(id: number, key: string, createdAt: string, at: string, extra: Partial<RunFiguresRow> = {}) {
  return run(id, key, createdAt, { status: 'done', state: 'done', doneAt: at, mergeOutcome: merged(at), ...extra });
}

/** What a quarter row holds, with the milestone 7 of the runs below unless told otherwise. */
interface Seed {
  at: string;
  step?: string;
  usd?: number;
  merged?: number;
  returns?: Record<string, number>;
  reasons?: Record<string, number>;
  milestoneId?: number | null;
}

/** The quarter rows of the seeds with the local key of their start for the unit of the range, as the read gives them. */
function quartersOf(seeds: Seed[], range: OverviewRange): QuarterRow[] {
  const keyOf = range === 'day' ? localHour : localDay;
  return seeds.map(
    ({ at, step = '', usd = 0, merged: count = 0, returns = {}, reasons = {}, milestoneId = 7 }) =>
      ({
        at,
        key: keyOf(at, WARSAW),
        step,
        usd,
        merged: count,
        returns,
        reasons,
        milestoneId,
        backlogId: 1,
      }) as QuarterRow,
  );
}

const SEEDS: Seed[] = [
  { at: '2026-11-09T09:00:00.000Z', step: 'plan', usd: 0.5 },
  { at: '2026-11-10T07:00:00.000Z', step: 'implement', usd: 1.25 },
  { at: '2026-11-10T07:30:00.000Z', step: 'code-review-quality', usd: 0.25 },
  { at: '2026-11-10T09:30:00.000Z', step: 'implement', usd: 0.125 },
  { at: '2026-11-08T10:00:00.000Z', step: PLANNER_STEP, usd: 0.3 },
  { at: '2026-11-10T08:30:00.000Z', merged: 1 },
  {
    at: '2026-11-10T07:30:00.000Z',
    returns: { checks: 1 },
    reasons: { [JSON.stringify(['checks', 'tests'])]: 1, [JSON.stringify(['checks', 'tests', 'test'])]: 1 },
  },
];

function reading(range: OverviewRange, extra: Partial<FiguresReading> = {}): FiguresReading {
  const epic = done(1, 'epic', '2026-11-09T08:00:00.000Z', '2026-11-10T08:30:00.000Z', {
    spentUsd: 0.5,
    subtasksUsd: 1.5,
    subtasksReturns: 1,
  });
  const task = done(2, 'epic-task', '2026-11-09T08:30:00.000Z', '2026-11-10T08:00:00.000Z', {
    parentRunId: 1,
    spentUsd: 1.5,
    activeMs: 90_000,
    returns: 1,
  });
  return {
    first: { firstRunAt: '2026-11-01T08:00:00.000Z', plannerAt: '2026-11-08T10:00:00.000Z' },
    quarters: quartersOf(SEEDS, range),
    runs: [epic, task, run(3, 'other', '2026-11-10T09:00:00.000Z', { spentUsd: 0.125, activeMs: 30_000 })],
    tasks: [],
    ...extra,
  };
}

const figuresOf = (range: OverviewRange, extra: Partial<FiguresReading> = {}): OverviewFigures =>
  OverviewFigures.of(reading(range, extra), { range, tzOffset: WARSAW }, NOW);

const answerOf = (figures: OverviewFigures) => figures.answer(VIEW, ALL_TIME, NO_BACKLOGS, NOW);

describe('OverviewFigures', () => {
  it('gives Day the spend, merges and returns of today, and the groups of the money add up to the period', () => {
    const { period, money, returns } = answerOf(figuresOf('day'));

    expect(period).toMatchObject({ usd: 1.625, merged: 1, returns: 1 });
    expect(money).toEqual({ reviewers: 0.25, code: 1.375, planning: 0, backlogPlanner: 0 });
    expect(Math.round(Object.values(money).reduce((sum, usd) => sum + usd, 0) * MICRO)).toBe(
      Math.round(period.usd * MICRO),
    );
    expect(returns.find((source) => source.name === 'Checks')?.count).toBe(1);
  });

  it('gives the week and all time what the quarter rows of their days hold, a planner turn in its own group', () => {
    for (const range of ['week', 'all'] as const) {
      const { period, money } = answerOf(figuresOf(range));

      expect(period).toMatchObject({ usd: 2.425, merged: 1, returns: 1 });
      expect(money).toEqual({ reviewers: 0.25, code: 1.375, planning: 0.5, backlogPlanner: 0.3 });
    }
  });

  it('counts the units of the runs merged in the range, an epic with the cost of its subtasks', () => {
    const { units, facts } = answerOf(figuresOf('week'));

    expect(units.tasks).toEqual({ count: 1, averageUsd: 1.5, medianUsd: 1.5, medianMs: 90_000 });
    expect(units.epics).toEqual({
      count: 1,
      medianTasks: 1,
      averageUsd: 2,
      medianUsd: 2,
      medianMs: 88_200_000,
    });
    expect(facts.firstTry).toMatchObject({ merged: 1, firstTry: 0 });
  });

  it('takes a task time of 0 into no median, and a run done before the range into no unit and no merge', () => {
    const quiet = reading('day');
    quiet.runs[1] = { ...quiet.runs[1], activeMs: 0 };

    expect(answerOf(OverviewFigures.of(quiet, { range: 'day', tzOffset: WARSAW }, NOW)).units.tasks.medianMs).toBe(0);

    const old = reading('day');
    old.runs[0] = { ...old.runs[0], doneAt: '2026-11-01T08:00:00.000Z' };
    old.quarters = quartersOf(
      SEEDS.filter(({ merged: count }) => !count),
      'day',
    );
    const answer = answerOf(OverviewFigures.of(old, { range: 'day', tzOffset: WARSAW }, NOW));
    expect(answer.period.merged).toBe(0);
    expect(answer.units.tasks.count).toBe(0);
  });

  describe('the figures of a milestone', () => {
    const READS = {
      milestones: [7, 8].map((id) => ({ id, status: 'active' as const, backlogName: 'main' })),
      etaOf: () => ({ leftMs: 3_600_000, doneAt: new Date(NOW + 3_600_000).toISOString() }),
      costOf: (id: number) =>
        id === 7 ? { usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 } : { usd: 0, tasksUsd: 0, plannerUsd: 0 },
      repositoriesOf: () => 2,
    };

    /** A task row for the epic and one for the other run, both in milestone 7. */
    const tasks = [
      taskRow(1, 'merged', {
        milestoneId: 7,
        createdAt: '2026-11-09T08:00:00.000Z',
        doneAt: '2026-11-10T08:30:00.000Z',
      }),
      taskRow(3, 'running', { milestoneId: 7, createdAt: '2026-11-10T09:00:00.000Z' }),
    ];

    const blockOf = (figures: OverviewFigures) => figures.blocksByMilestone(NOW, READS).get(7);

    it('counts the returns, units and shape of the runs of the milestone', () => {
      const block = blockOf(figuresOf('all', { tasks }));

      expect(block?.tasks).toMatchObject({ merged: 1, running: 1, total: 2, percent: 50, epics: 1, subtasks: 1 });
      expect(block?.sentBack).toEqual({ review: 0, checks: 1, pipeline: 0, total: 1 });
      expect(block?.money.total).toMatchObject({ usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 });
      expect(block?.money.epic).toEqual({ usd: 2, ms: 88_200_000, finished: 1, subtasks: 1 });
      expect(block?.money.subtask).toEqual({ usd: 1.5, ms: 90_000, finished: 1 });
      expect(block?.time).toMatchObject({ finished: false, leftMs: 3_600_000 });
    });

    it('leaves out the runs and the rows of no milestone', () => {
      const loose = reading('all', { tasks });
      loose.runs = loose.runs.map((one) => ({ ...one, milestoneId: null }));
      loose.quarters = loose.quarters.map((row) => ({ ...row, milestoneId: null }));
      const figures = OverviewFigures.of(loose, { range: 'all', tzOffset: WARSAW }, NOW);

      expect(blockOf(figures)?.sentBack.total).toBe(0);
      expect(blockOf(figures)?.money.epic).toBeNull();
      expect(answerOf(figures).units).toEqual(answerOf(figuresOf('all', { tasks })).units);
    });

    it('gives a milestone with no task rows a zero block, and a run the returns kept for it and its subtasks', () => {
      const figures = figuresOf('all', { tasks });

      expect(figures.blocksByMilestone(NOW, READS).get(8)?.tasks).toMatchObject({ total: 0, percent: 0 });
      expect(figures.sentBackOf('epic')).toBe(1);
      expect(figures.sentBackOf('epic-task')).toBe(1);
      expect(figures.sentBackOf('other')).toBe(0);
      expect(figures.sentBackOf('unknown')).toBe(0);
    });

    it('gives the returns of the days of the range only', () => {
      const day = blockOf(figuresOf('day', { tasks }));
      const old = reading('day', { tasks });
      old.quarters = quartersOf(
        [
          {
            at: '2026-11-02T07:30:00.000Z',
            returns: { review: 1 },
            reasons: { [JSON.stringify(['review', 'code'])]: 1 },
          },
        ],
        'day',
      );

      expect(day?.sentBack.checks).toBe(1);
      expect(blockOf(OverviewFigures.of(old, { range: 'day', tzOffset: WARSAW }, NOW))?.sentBack.total).toBe(0);
    });

    it('gives a task with no milestone no block', () => {
      const withLoose = [
        ...tasks,
        taskRow(9, 'running', {
          milestoneId: null,
          milestoneNumber: null,
          milestoneTitle: null,
          milestoneStatus: null,
        }),
      ];
      const figures = figuresOf('all', { tasks: withLoose });

      expect([...figures.blocksByMilestone(NOW, READS).keys()]).toEqual([7, 8]);
      expect(figures.blocksByMilestone(NOW, READS)).toEqual(figuresOf('all', { tasks }).blocksByMilestone(NOW, READS));
    });
  });
});
