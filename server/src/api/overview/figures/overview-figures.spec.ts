import type { QuarterRow } from '../../../history/kept-figures/figure-reads';
import type { MilestoneRunFigures } from '../../../history/kept-figures/units/unit-reads';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { localDay } from '../../../core/runtime/local-day';
import { MICRO } from '../milestones/milestone-sums';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import { OverviewFigures, type FiguresReading } from './overview-figures';

const NOW = Date.parse('2026-11-10T11:30:00.000Z');
const WARSAW = -60;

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

/** The quarter rows of the seeds with the local day of their start, as the read gives them. */
function quartersOf(seeds: Seed[]): QuarterRow[] {
  return seeds.map(
    ({ at, step = '', usd = 0, merged: count = 0, returns = {}, reasons = {}, milestoneId = 7 }) =>
      ({
        at,
        key: localDay(at, WARSAW),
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

/** What the database counts of the one epic with its subtask and the other task of milestone 7, as `UnitReads` gives it. */
const FIGURES: { milestones: MilestoneRunFigures[] } = {
  milestones: [
    {
      milestoneId: 7,
      epics: { count: 1, micro: 2 * MICRO, ms: 88_200_000, timed: 1, inside: 1 },
      subtasks: { count: 1, micro: 1.5 * MICRO, ms: 90_000, timed: 1, inside: 0 },
      shape: { epics: 1, subtasks: 1 },
    },
  ],
};

function reading(extra: Partial<FiguresReading> = {}): FiguresReading {
  return {
    first: { firstRunAt: '2026-11-01T08:00:00.000Z', plannerAt: '2026-11-08T10:00:00.000Z' },
    quarters: quartersOf(SEEDS),
    figures: FIGURES,
    sentBack: new Map([
      ['epic', 1],
      ['epic-task', 1],
    ]),
    tasks: [],
    settled: [],
    ...extra,
  };
}

const figuresOf = (extra: Partial<FiguresReading> = {}): OverviewFigures =>
  OverviewFigures.of(reading(extra), WARSAW, NOW);

describe('OverviewFigures', () => {
  describe('the figures of a milestone', () => {
    const READS = {
      milestones: [7, 8].map((id) => ({ id, status: 'active' as const, backlogName: 'main' })),
      etaOf: () => ({ leftMs: 3_600_000, doneAt: new Date(NOW + 3_600_000).toISOString() }),
      costOf: (id: number) =>
        id === 7 ? { usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 } : { usd: 0, tasksUsd: 0, plannerUsd: 0 },
      repositoriesOf: () => 2,
      pausedOf: () => false,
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
      const block = blockOf(figuresOf({ tasks }));

      expect(block?.tasks).toMatchObject({ merged: 1, running: 1, total: 2, percent: 50, epics: 1, subtasks: 1 });
      expect(block?.sentBack).toEqual({ review: 0, checks: 1, pipeline: 0, total: 1 });
      expect(block?.money.total).toMatchObject({ usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 });
      expect(block?.money.epic).toEqual({ usd: 2, ms: 88_200_000, finished: 1, subtasks: 1 });
      expect(block?.money.subtask).toEqual({ usd: 1.5, ms: 90_000, finished: 1 });
      expect(block?.time).toMatchObject({ finished: false, leftMs: 3_600_000 });
    });

    it('leaves out the rows of no milestone and the figures of a milestone that has none', () => {
      const loose = reading({ tasks, figures: { milestones: [] } });
      loose.quarters = loose.quarters.map((row) => ({ ...row, milestoneId: null }));
      const figures = OverviewFigures.of(loose, WARSAW, NOW);

      expect(blockOf(figures)?.sentBack.total).toBe(0);
      expect(blockOf(figures)?.money.epic).toBeNull();
    });

    it('counts the settled tasks outside an active milestone in the block, and starts its time at the earliest of them', () => {
      const settled = [
        {
          backlogId: 1,
          milestoneId: 7,
          status: 'merged' as const,
          count: 3,
          startedAt: '2026-11-02T08:00:00.000Z',
          mergedAt: '2026-11-04T08:00:00.000Z',
        },
        { backlogId: 1, milestoneId: 7, status: 'skipped' as const, count: 2, startedAt: null, mergedAt: null },
      ];
      const block = blockOf(figuresOf({ tasks, settled }));

      expect(block?.tasks).toMatchObject({ merged: 4, running: 1, total: 5, percent: 80 });
      expect(block?.time.startedAt).toBe('2026-11-02T08:00:00.000Z');
    });

    it('gives a milestone with no task rows a zero block, and a run the returns kept for it and its subtasks', () => {
      const figures = figuresOf({ tasks });

      expect(figures.blocksByMilestone(NOW, READS).get(8)?.tasks).toMatchObject({ total: 0, percent: 0 });
      expect(figures.sentBackOf('epic')).toBe(1);
      expect(figures.sentBackOf('epic-task')).toBe(1);
      expect(figures.sentBackOf('other')).toBe(0);
      expect(figures.sentBackOf('unknown')).toBe(0);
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
      const figures = figuresOf({ tasks: withLoose });

      expect([...figures.blocksByMilestone(NOW, READS).keys()]).toEqual([7, 8]);
      expect(figures.blocksByMilestone(NOW, READS)).toEqual(figuresOf({ tasks }).blocksByMilestone(NOW, READS));
    });
  });
});
