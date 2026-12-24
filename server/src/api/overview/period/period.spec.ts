import type { StatsReason } from '../../../contract/api';
import { PLANNER_STEP } from '../../../history/kept-figures/figure-writes';
import { localDay } from '../../done-lately/local-day';
import { keptBucketsOf, localHour } from '../../stats/counting';
import { factsOf, type AllTimeFacts } from './facts';
import { moneyOf } from './money';
import { periodOf, windowOf, type CountWindow, type FirstTimes } from './period';
import { sourcesOf } from './sources';
import { mergedRunsOf, unitsOfValues, unitValuesOf, type UnitRun } from './units';

const WARSAW = -60;
// 12:30 in Warsaw on 2026-11-10.
const NOW = Date.parse('2026-11-10T11:30:00.000Z');
const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });

const FIRST: FirstTimes = { firstRunAt: '2026-11-01T00:00:00.000Z', plannerAt: null };

/** What a quarter row is seeded with: its start, its step and what it holds. */
interface Seed {
  at: string;
  step?: string;
  usd?: number;
  merged?: number;
  returns?: Record<string, number>;
}

/** The quarter rows of the seeds, each with the local key of its start for the window's unit, as `FigureReads.quarters` gives it. */
function quartersOf(seeds: Seed[], window: CountWindow) {
  const keyOf = window.unit === 'day' ? localDay : localHour;
  return seeds.map(({ at, step = '', usd = 0, merged = 0, returns = {} }) => ({
    key: keyOf(at, window.tzOffset),
    step,
    usd,
    merged,
    returns,
    reasons: {},
  }));
}

function periodIn(seeds: Seed[], window: CountWindow) {
  return periodOf(keptBucketsOf(quartersOf(seeds, window), window), window, NOW);
}

describe('periodOf', () => {
  const seeds: Seed[] = [
    { at: '2026-11-09T23:30:00.000Z', step: 'implement', usd: 1 },
    { at: '2026-11-10T08:10:00.000Z', step: 'implement', usd: 2 },
    { at: '2026-11-10T08:40:00.000Z', step: 'code-review', usd: 5 },
    { at: '2026-11-08T08:40:00.000Z', step: 'implement', usd: 9 },
    { at: '2026-11-10T08:15:00.000Z', merged: 1 },
    { at: '2026-11-09T08:15:00.000Z', merged: 1 },
    { at: '2026-11-10T08:30:00.000Z', returns: { review: 1 } },
  ];

  it('gives Day the 24 local hours of today, the hours to come empty, and the busiest hour', () => {
    const period = periodIn(seeds, windowOf(FIRST, 'day', NOW, WARSAW));

    expect(period.buckets).toHaveLength(24);
    expect(period.buckets[0]).toMatchObject({ start: '2026-11-09T23:00:00.000Z', label: '00', usd: 1, future: false });
    expect(period.buckets[1].label).toBe('');
    expect(period.buckets[9]).toMatchObject({ usd: 7, merged: 1, future: false });
    expect(period.buckets[12]).toMatchObject({ future: false });
    expect(period.buckets[13]).toMatchObject({ future: true, usd: 0 });
    expect(period.busiest).toBe(9);
    expect(period.from).toBe('2026-11-09T23:00:00.000Z');
    expect(period).toMatchObject({ merged: 1, usd: 8, returns: 1, returnsPerTask: 1 });
  });

  it('gives the other ranges local days, and a day holds what its hours hold', () => {
    const week = periodIn(seeds, windowOf(FIRST, 'week', NOW, WARSAW));
    const all = periodIn(seeds, windowOf(FIRST, 'all', NOW, WARSAW));

    expect(week.buckets).toHaveLength(7);
    expect(week.buckets[6]).toMatchObject({ start: '2026-11-09T23:00:00.000Z', label: '10 Nov', usd: 8, merged: 1 });
    expect(week.usd).toBe(17);
    expect(week.merged).toBe(2);
    expect(week.returnsPerTask).toBe(0.5);
    // Every day since the first run, whatever the week reaches back to.
    expect(all.buckets).toHaveLength(10);
    expect(all.usd).toBe(week.usd);
  });

  it('cuts days at the midnight of a viewer ahead of UTC by 5:30', () => {
    const ist = windowOf(FIRST, 'week', NOW, -330);

    const week = periodIn(
      [
        { at: '2026-11-09T18:20:00.000Z', usd: 2 },
        { at: '2026-11-09T18:40:00.000Z', usd: 3 },
      ],
      ist,
    );

    // 18:20 is before the viewer's midnight, 18:40 after it.
    expect(week.buckets.slice(-2).map(({ start, usd }) => [start, usd])).toEqual([
      ['2026-11-08T18:30:00.000Z', 2],
      ['2026-11-09T18:30:00.000Z', 3],
    ]);
  });

  it('starts a range no earlier than the first run, and the first planner turn when it came before', () => {
    const early: FirstTimes = { firstRunAt: '2026-11-08T10:00:00.000Z', plannerAt: null };
    expect(periodIn([], windowOf(early, '30d', NOW, WARSAW)).buckets).toHaveLength(3);
    const turned = { ...early, plannerAt: '2026-11-06T10:00:00.000Z' };
    const seeded = [{ at: '2026-11-06T10:00:00.000Z', step: PLANNER_STEP, usd: 4 }];
    const period = periodIn(seeded, windowOf(turned, '30d', NOW, WARSAW));
    expect(period.buckets).toHaveLength(5);
    expect(period.usd).toBe(4);
  });

  it('has no busiest bucket and no returns per task when nothing happened', () => {
    const period = periodIn([], windowOf(FIRST, 'week', NOW, WARSAW));
    expect(period).toMatchObject({ usd: 0, merged: 0, returnsPerTask: 0, busiest: null });
  });
});

function run(id: number, extra: Partial<UnitRun> = {}): UnitRun {
  return {
    id,
    parentRunId: null,
    planned: 0,
    state: 'done',
    mergeOutcome: MERGED,
    createdAt: '2026-11-10T00:00:00.000Z',
    doneAt: '2026-11-10T04:00:00.000Z',
    milestoneId: null,
    spentUsd: 0,
    activeMs: id * 1000,
    returns: 0,
    subtasksUsd: 0,
    ...extra,
  };
}

describe('unitsOfValues', () => {
  it('counts the tasks and epics merged, an epic with the cost of its tasks and no turn', () => {
    const runs = [
      run(1, { spentUsd: 2 }),
      run(2, { spentUsd: 1, subtasksUsd: 15 }),
      run(3, { parentRunId: 2, spentUsd: 3 }),
      run(4, { parentRunId: 2, spentUsd: 5 }),
      run(5, { parentRunId: 2, spentUsd: 7, mergeOutcome: null }),
    ];

    expect(unitsOfValues(unitValuesOf(runs))).toEqual({
      // The run alone and the two merged subtasks; the skipped subtask is no task.
      tasks: { count: 3, averageUsd: 3.33, medianUsd: 3, medianMs: 3000 },
      // The epic: 1 + 3 + 5 + 7 with its skipped subtask's spend, 2 tasks inside, 4 hours.
      epics: { count: 1, medianTasks: 2, averageUsd: 16, medianUsd: 16, medianMs: 4 * 3_600_000 },
    });
  });

  it('gives the tasks merged their returns, for the first-try count, and takes no time of 0 into the median', () => {
    const runs = [run(1, { returns: 1 }), run(2), run(3, { parentRunId: 2, returns: 2, activeMs: 0 })];

    const { tasks } = unitValuesOf(runs);

    expect(tasks.map(({ returns }) => returns)).toEqual([1, 2]);
    expect(unitsOfValues({ tasks, epics: [] }).tasks.medianMs).toBe(1000);
  });

  it('leaves out a planned run, a run that did not merge and a subtask of a run not listed', () => {
    const runs = [
      run(1, { planned: 1, state: 'waiting', mergeOutcome: null }),
      run(2, { mergeOutcome: JSON.stringify({ closed: { repo: 'r', by: null, at: 'x' } }) }),
      run(6, { parentRunId: 99 }),
    ];

    const { tasks, epics } = unitsOfValues(unitValuesOf(runs));
    expect(tasks).toEqual({ count: 0, averageUsd: 0, medianUsd: 0, medianMs: 0 });
    expect(epics.count).toBe(0);
  });

  it('lists the top-level runs done in the range and their subtasks, whenever they were created', () => {
    const runs = [
      run(1, { doneAt: '2026-11-05T00:00:00.000Z' }),
      run(2, { parentRunId: 1, doneAt: null }),
      run(3, { doneAt: '2026-10-05T00:00:00.000Z' }),
      run(4, { doneAt: null }),
      run(5, { planned: 1, doneAt: '2026-11-06T00:00:00.000Z' }),
    ];

    expect(mergedRunsOf(runs, '2026-11-01T00:00:00.000Z').map(({ id }) => id)).toEqual([1, 2]);
    expect(mergedRunsOf(runs, null).map(({ id }) => id)).toEqual([1, 2, 3]);
  });
});

describe('sourcesOf', () => {
  const reason = (name: string, returns: number): StatsReason => ({ name, returns });

  it('lists the reviewers, checks and CI, the largest first, a source with none at zero', () => {
    expect(sourcesOf([reason('checks', 5), reason('code', 7), reason('pipeline', 2)])).toEqual([
      { name: 'code', kind: 'reviewer', count: 7, retired: false },
      { name: 'Checks', kind: 'check', count: 5, retired: false },
      { name: 'CI', kind: 'check', count: 2, retired: false },
      { name: 'behavior', kind: 'reviewer', count: 0, retired: false },
      { name: 'requirements', kind: 'reviewer', count: 0, retired: false },
    ]);
  });

  it('shows a retired reviewer under its own name only with returns in the range', () => {
    const sources = sourcesOf([reason('quality', 3), reason('security', 0), reason('implement', 9)]);

    expect(sources[0]).toEqual({ name: 'quality', kind: 'reviewer', count: 3, retired: true });
    expect(sources.map(({ name }) => name)).not.toContain('security');
    expect(sources.map(({ name }) => name)).not.toContain('implement');
  });
});

describe('moneyOf', () => {
  it('splits the quarter rows into four groups that add up to what they hold', () => {
    const money = moneyOf([
      { step: 'code-review-code', usd: 1 },
      { step: 'code-review-report', usd: 2 },
      { step: 'implement', usd: 2 },
      { step: '', usd: 4 },
      { step: 'plan', usd: 8 },
      { step: PLANNER_STEP, usd: 32 },
    ]);

    expect(money).toEqual({ reviewers: 3, code: 6, planning: 8, backlogPlanner: 32 });
  });
});

describe('facts', () => {
  const epics: AllTimeFacts['epics'] = {
    epicCount: 2,
    taskCount: 6,
    averageEpicUsd: 20,
    averageTaskUsd: 4,
    priciest: {
      key: 'f95',
      title: 'Big',
      tasks: 7,
      createdAt: '2026-11-10T00:00:00.000Z',
      doneAt: '2026-11-10T12:20:24.000Z',
      returns: 3,
      usd: 41.234,
    },
  };
  const times: AllTimeFacts['times'] = { taskMs: 1_800_000, epicMs: 7_200_000 };

  it('builds the three facts', () => {
    expect(factsOf({ merged: 59, firstTry: 5 }, { firstTry: { merged: 40, firstTry: 10 }, epics, times })).toEqual({
      firstTry: { merged: 59, firstTry: 5, allTimeOneIn: 4 },
      epicInTasks: { ratio: 5, epicUsd: 20, taskUsd: 4, epicMs: 7_200_000, taskMs: 1_800_000 },
      priciestEpic: { key: 'f95', title: 'Big', tasks: 7, hours: 12.3, returns: 3, usd: 41.23 },
    });
  });

  it('has no all-time share and no epic facts without a first-try merge or an epic', () => {
    const none = { ...epics, epicCount: 0, priciest: null };
    expect(factsOf({ merged: 0, firstTry: 0 }, { firstTry: { merged: 3, firstTry: 0 }, epics: none, times })).toEqual({
      firstTry: { merged: 0, firstTry: 0, allTimeOneIn: null },
      epicInTasks: null,
      priciestEpic: null,
    });
  });
});
