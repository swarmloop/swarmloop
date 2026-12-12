import type { StatsReason } from '../../../contract/api';
import type { StatsRunRow } from '../../../history/stats/stats.repository';
import { bucketsOf } from '../../stats/counting';
import { factsOf, firstTryOf, type AllTimeFacts } from './facts';
import { moneyOf } from './money';
import { periodOf, windowOf, type CountWindow, type PeriodRows } from './period';
import { sourcesOf } from './sources';
import { mergedTaskIds, unitsOfValues, unitValuesOf } from './units';

const WARSAW = -60;
// 12:30 in Warsaw on 2026-11-10.
const NOW = Date.parse('2026-11-10T11:30:00.000Z');
const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });

const NONE: PeriodRows = { firstRunAt: '2026-11-01T00:00:00.000Z', steps: [], turns: [], doneRuns: [], loops: [] };

function rows(extra: Partial<PeriodRows>): PeriodRows {
  return { ...NONE, ...extra };
}

function step(step: string, usd: number, finishedAt: string) {
  return { step, usd, finishedAt };
}

function merged(id: number, doneAt: string) {
  return { id, state: 'done', mergeOutcome: MERGED, doneAt };
}

function periodIn(data: PeriodRows, window: CountWindow) {
  return periodOf(bucketsOf(data, window), window, NOW);
}

describe('periodOf', () => {
  const data = rows({
    steps: [
      step('implement', 1, '2026-11-09T23:30:00.000Z'),
      step('implement', 2, '2026-11-10T08:10:00.000Z'),
      step('code-review', 5, '2026-11-10T08:40:00.000Z'),
      step('implement', 9, '2026-11-08T08:40:00.000Z'),
    ],
    doneRuns: [merged(1, '2026-11-10T08:20:00.000Z'), merged(2, '2026-11-09T08:20:00.000Z')],
    loops: [
      { counter: 'review', createdAt: '2026-11-10T08:30:00.000Z' },
      { counter: 'merge-watch', createdAt: '2026-11-10T08:30:00.000Z' },
    ],
  });

  it('gives Day the 24 local hours of today, the hours to come empty, and the busiest hour', () => {
    const period = periodIn(data, windowOf(data, 'day', NOW, WARSAW));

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
    const week = periodIn(data, windowOf(data, 'week', NOW, WARSAW));
    const all = periodIn(data, windowOf(data, 'all', NOW, WARSAW));

    expect(week.buckets).toHaveLength(7);
    expect(week.buckets[6]).toMatchObject({ start: '2026-11-09T23:00:00.000Z', label: '10 Nov', usd: 8, merged: 1 });
    expect(week.usd).toBe(17);
    expect(week.merged).toBe(2);
    expect(week.returnsPerTask).toBe(0.5);
    // Every day since the first run, whatever the week reaches back to.
    expect(all.buckets).toHaveLength(10);
    expect(all.usd).toBe(week.usd);
  });

  it('starts a range no earlier than the first run, and the first planner turn when it came before', () => {
    const early = rows({ firstRunAt: '2026-11-08T10:00:00.000Z' });
    expect(periodIn(early, windowOf(early, '30d', NOW, WARSAW)).buckets).toHaveLength(3);
    const turned = rows({ ...early, turns: [{ usd: 4, finishedAt: '2026-11-06T10:00:00.000Z' }] });
    const period = periodIn(turned, windowOf(turned, '30d', NOW, WARSAW));
    expect(period.buckets).toHaveLength(5);
    expect(period.usd).toBe(4);
  });

  it('has no busiest bucket and no returns per task when nothing happened', () => {
    const period = periodIn(NONE, windowOf(NONE, 'week', NOW, WARSAW));
    expect(period).toMatchObject({ usd: 0, merged: 0, returnsPerTask: 0, busiest: null });
  });
});

function run(id: number, extra: Partial<StatsRunRow> = {}): StatsRunRow {
  return {
    id,
    key: `r${id}`,
    prompt: '',
    status: 'done',
    runtime: 'claude',
    createdAt: '2026-11-10T00:00:00.000Z',
    milestoneId: null,
    state: 'done',
    mergeOutcome: MERGED,
    doneAt: '2026-11-10T04:00:00.000Z',
    ...extra,
  };
}

describe('unitsOfValues', () => {
  const usd = new Map([
    [1, 2],
    [2, 1],
    [3, 3],
    [4, 5],
    [5, 7],
    [6, 100],
  ]);
  const reads = {
    usdOf: (id: number) => usd.get(id) ?? 0,
    workMsOf: (id: number) => id * 1000,
  };

  it('counts the tasks and epics merged, an epic with the cost of its tasks and no turn', () => {
    const runs = [
      run(1),
      run(2),
      run(3, { parentRunId: 2 }),
      run(4, { parentRunId: 2 }),
      run(5, { parentRunId: 2, mergeOutcome: null }),
    ];

    expect(unitsOfValues(unitValuesOf(runs, reads))).toEqual({
      // The run alone and the two merged subtasks; the skipped subtask is no task.
      tasks: { count: 3, averageUsd: 3.33, medianUsd: 3, medianMs: 3000 },
      // The epic: 1 + 3 + 5 + 7 with its skipped subtask's spend, 2 tasks inside, 4 hours.
      epics: { count: 1, medianTasks: 2, averageUsd: 16, medianUsd: 16, medianMs: 4 * 3_600_000 },
    });
  });

  it('names the tasks merged, for the first-try count', () => {
    const runs = [run(1), run(2), run(3, { parentRunId: 2 }), run(4, { parentRunId: 2, mergeOutcome: null })];

    expect(mergedTaskIds(runs)).toEqual([1, 3]);
  });

  it('leaves out a planned run, a run that did not merge and a subtask of a run not listed', () => {
    const runs = [
      run(1, { planned: 1, state: 'waiting', mergeOutcome: null }),
      run(2, { mergeOutcome: JSON.stringify({ closed: { repo: 'r', by: null, at: 'x' } }) }),
      run(6, { parentRunId: 99 }),
    ];

    const { tasks, epics } = unitsOfValues(unitValuesOf(runs, reads));
    expect(tasks).toEqual({ count: 0, averageUsd: 0, medianUsd: 0, medianMs: 0 });
    expect(epics.count).toBe(0);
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
  it('splits the range into four groups that add up to the period, leaving out what finished outside it', () => {
    const data = rows({
      steps: [
        step('code-review-code', 1, '2026-11-10T08:00:00.000Z'),
        step('code-review-report', 2, '2026-11-10T08:00:00.000Z'),
        step('implement', 2, '2026-11-10T08:00:00.000Z'),
        step('', 4, '2026-11-10T09:00:00.000Z'),
        step('plan', 8, '2026-11-10T09:00:00.000Z'),
        step('implement', 16, '2026-10-20T09:00:00.000Z'),
      ],
      turns: [{ usd: 32, finishedAt: '2026-11-10T10:00:00.000Z' }],
    });
    const window = windowOf(data, 'week', NOW, WARSAW);

    const money = moneyOf(data, window);

    expect(money).toEqual({ reviewers: 3, code: 6, planning: 8, backlogPlanner: 32 });
    expect(Object.values(money).reduce((sum, usd) => sum + usd, 0)).toBe(periodIn(data, window).usd);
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

  it('counts a task merged on the first try: only a loop row of a return spoils it, never a rebase relaunch', () => {
    const loops = [
      { runId: 1, counter: 'review' },
      { runId: 2, counter: 'merge-watch' },
      { runId: 3, counter: 'stall' },
      { runId: 9, counter: 'checks' },
    ];

    // Task 4 had a relaunch after a rebase, which is a flows row and no loop row at all.
    expect(firstTryOf([1, 2, 3, 4], loops)).toEqual({ merged: 4, firstTry: 3 });
  });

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
