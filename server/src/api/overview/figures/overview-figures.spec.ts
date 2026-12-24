import type { OverviewRange, RunsView } from '../../../contract/api';
import type { FamilyRows, StatsLoopRow, StatsRunRow, StatsStepRow } from '../../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../../history/stats/turns';
import type { AllTimeFacts } from '../period/facts';
import { NO_BACKLOGS } from '../overview.spec-helpers';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import { MICRO } from './family-figures';
import { OverviewFigures, type FiguresReading } from './overview-figures';

const NOW = Date.parse('2026-11-10T11:30:00.000Z');
const WARSAW = -60;
const RANGES: OverviewRange[] = ['day', 'week', '30d', 'all'];
const VIEW: RunsView = { runs: [] };
const ALL_TIME = {
  firstTry: { merged: 4, firstTry: 2 },
  epics: { epicCount: 0, taskCount: 0, averageEpicUsd: 0, averageTaskUsd: 0 },
  times: { taskMs: null, epicMs: null },
} as unknown as AllTimeFacts;

const merged = (at: string): string => JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at } } });

function run(id: number, key: string, createdAt: string, extra: Partial<StatsRunRow> = {}): StatsRunRow {
  return {
    id,
    key,
    prompt: '',
    status: 'running',
    runtime: 'claude',
    createdAt,
    state: 'working',
    milestoneId: null,
    spentUsd: 0,
    activeMs: 0,
    ...extra,
  };
}

function done(id: number, key: string, createdAt: string, at: string, extra: Partial<StatsRunRow> = {}): StatsRunRow {
  return run(id, key, createdAt, { status: 'done', state: 'done', doneAt: at, mergeOutcome: merged(at), ...extra });
}

function step(runId: number, usd: number, finishedAt: string, name = 'implement'): StatsStepRow {
  return { runId, step: name, usd, finishedAt } as StatsStepRow;
}

function loop(runId: number, counter: string, createdAt: string, reason = ''): StatsLoopRow {
  return { runId, counter, reason, createdAt };
}

function turn(id: number, usd: number, finishedAt: string, milestoneId: number | null = 7): StatsTurnRow {
  return {
    id,
    backlogId: 1,
    milestoneId,
    runtime: 'claude',
    model: 'm',
    effort: null,
    tokensIn: 1,
    tokensOut: 1,
    usd,
    finishedAt,
    open: false,
  };
}

/** The family of the top-level run with this id, as `families` reads it. */
function familyOf(reading: FiguresReading, topId: number): FamilyRows {
  const runs = reading.runs.filter((one) => one.id === topId || one.parentRunId === topId);
  const ids = new Set(runs.map(({ id }) => id));
  return {
    runs,
    doneRuns: reading.doneRuns.filter(({ id }) => ids.has(id)),
    steps: reading.steps.filter(({ runId }) => ids.has(runId)),
    loops: reading.loops.filter(({ runId }) => ids.has(runId)),
  };
}

function base(): FiguresReading {
  const epic = done(1, 'epic', '2026-11-09T08:00:00.000Z', '2026-11-10T08:30:00.000Z', { spentUsd: 0.5 });
  const task = done(2, 'epic-task', '2026-11-09T08:30:00.000Z', '2026-11-10T08:00:00.000Z', {
    parentRunId: 1,
    state: 'done',
    spentUsd: 1.5,
    activeMs: 90_000,
  });
  return {
    firstRunAt: '2026-11-01T08:00:00.000Z',
    runs: [epic, task, run(3, 'other', '2026-11-10T09:00:00.000Z', { spentUsd: 0.125, activeMs: 30_000 })],
    doneRuns: [{ id: 1, state: 'done', mergeOutcome: epic.mergeOutcome, doneAt: epic.doneAt }],
    steps: [
      step(1, 0.5, '2026-11-09T09:00:00.000Z', 'plan'),
      step(2, 1.25, '2026-11-10T07:00:00.000Z'),
      step(2, 0.25, '2026-11-10T07:30:00.000Z', 'code-review-quality'),
      step(3, 0.125, '2026-11-10T09:30:00.000Z'),
    ],
    turns: [turn(1, 0.3, '2026-11-08T10:00:00.000Z')],
    loops: [loop(2, 'checks', '2026-11-10T07:40:00.000Z')],
    tasks: [],
  };
}

function counted(reading: FiguresReading, range: OverviewRange): OverviewFigures {
  return OverviewFigures.count(reading, { range, tzOffset: WARSAW }, NOW);
}

/** What the figures answer for `now`. */
const answerOf = (figures: OverviewFigures): ReturnType<OverviewFigures['answer']> =>
  figures.answer(VIEW, ALL_TIME, NO_BACKLOGS, NOW);

describe('OverviewFigures', () => {
  describe.each(RANGES)('range %s: figures moved answer as figures counted at once', (range) => {
    it('a family step finished', () => {
      const figures = counted(base(), range);
      const after = base();
      after.steps.push(step(3, 0.75, '2026-11-10T10:00:00.000Z', 'code-review-security'));
      figures.moveFamilies(familyOf(after, 3), ['other']);
      expect(answerOf(figures)).toEqual(answerOf(counted(after, range)));
    });

    it('a return recorded', () => {
      const figures = counted(base(), range);
      const after = base();
      after.loops.push(loop(3, 'checks', '2026-11-10T10:00:00.000Z'), loop(2, 'pipeline', '2026-11-10T10:10:00.000Z'));
      figures.moveFamilies(familyOf(after, 3), ['other']);
      figures.moveFamilies(familyOf(after, 1), ['epic']);
      expect(answerOf(figures)).toEqual(answerOf(counted(after, range)));
    });

    it('a run merged', () => {
      const figures = counted(base(), range);
      const after = base();
      const at = '2026-11-10T10:45:00.000Z';
      after.runs[2] = done(3, 'other', '2026-11-10T09:00:00.000Z', at);
      after.doneRuns.push({ id: 3, state: 'done', mergeOutcome: merged(at), doneAt: at });
      figures.moveFamilies(familyOf(after, 3), ['other']);
      expect(answerOf(figures)).toEqual(answerOf(counted(after, range)));
      expect(answerOf(figures).units.tasks.count).toBe(2);
    });

    it('a family removed', () => {
      const figures = counted(base(), range);
      const after = base();
      after.runs = after.runs.filter(({ id }) => id === 3);
      after.doneRuns = [];
      after.steps = after.steps.filter(({ runId }) => runId === 3);
      after.loops = [];
      figures.moveFamilies({ ...familyOf(after, 99) }, ['epic']);
      expect(answerOf(figures)).toEqual(answerOf(counted(after, range)));
    });

    it('a planner turn ended', () => {
      const figures = counted(base(), range);
      const after = base();
      after.turns.push(turn(2, 0.45, '2026-11-10T10:00:00.000Z'));
      figures.moveTurns([turn(2, 0.45, '2026-11-10T10:00:00.000Z')]);
      expect(answerOf(figures)).toEqual(answerOf(counted(after, range)));
    });
  });

  it('keeps money in micro-dollars and the groups add up to the period', () => {
    const answer = answerOf(counted(base(), 'all'));
    const { reviewers, planning, code, backlogPlanner } = answer.money;
    expect(Math.round((reviewers + planning + code + backlogPlanner) * MICRO)).toBe(
      Math.round(answer.period.usd * MICRO),
    );
    expect(answer.returns.find((source) => source.name === 'Checks')?.count).toBe(1);
  });

  it('leaves a done run before the range out, and shows the day it was counted on', () => {
    const figures = counted(base(), 'day');
    expect(figures.day).toBe('2026-11-10');
    expect(answerOf(figures).period.merged).toBe(1);
    const old = base();
    old.doneRuns[0] = { ...old.doneRuns[0], doneAt: '2026-11-01T08:00:00.000Z' };
    expect(answerOf(counted(old, 'day')).period.merged).toBe(0);
  });

  it('asks again only for the planner turns still running', () => {
    const figures = counted(base(), 'week');
    figures.moveTurns([{ ...turn(5, 0, '2026-11-10T10:00:00.000Z'), tokensIn: 0, tokensOut: 0, open: true }]);
    expect(figures.lastTurnId).toBe(5);
    expect(figures.openTurnIds).toEqual([5]);
    figures.moveTurns([turn(5, 0.2, '2026-11-10T10:05:00.000Z')]);
    expect(figures.openTurnIds).toEqual([]);
    figures.moveTurns([{ ...turn(6, 0, '2026-11-10T10:06:00.000Z'), tokensIn: 0, tokensOut: 0 }]);
    expect(figures.openTurnIds).toEqual([]);
  });

  it('starts the last turn id at the one the count was given', () => {
    const floor = { lastId: 9, openIds: [3] };
    const figures = OverviewFigures.count({ ...base(), turns: [] }, { range: 'week', tzOffset: 0 }, NOW, floor);
    expect(figures.lastTurnId).toBe(9);
    expect(figures.openTurnIds).toEqual([3]);
  });

  describe('the figures of a milestone', () => {
    const READS = {
      milestones: [7, 8].map((id) => ({ id, status: 'active' as const, backlogName: 'main' })),
      etaOf: () => ({ leftMs: 3_600_000, doneAt: new Date(NOW + 3_600_000).toISOString() }),
      costOf: (id: number) =>
        id === 7 ? { usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 } : { usd: 0, tasksUsd: 0, plannerUsd: 0 },
      repositoriesOf: () => 2,
    };

    /** The base rows with the epic family and the other run in milestone 7, and a task row for each of the two. */
    function inMilestone(): FiguresReading {
      const reading = base();
      reading.runs = reading.runs.map((one) => ({ ...one, milestoneId: 7 }));
      reading.tasks = [
        taskRow(1, 'merged', {
          milestoneId: 7,
          createdAt: '2026-11-09T08:00:00.000Z',
          doneAt: '2026-11-10T08:30:00.000Z',
        }),
        taskRow(3, 'running', { milestoneId: 7, createdAt: '2026-11-10T09:00:00.000Z' }),
      ];
      return reading;
    }

    const blockOf = (figures: OverviewFigures) => figures.blocksByMilestone(NOW, READS).get(7);

    it('counts the returns, units and spend of the families of the milestone', () => {
      const block = blockOf(counted(inMilestone(), 'all'));
      expect(block?.tasks).toMatchObject({ merged: 1, running: 1, total: 2, percent: 50, epics: 1, subtasks: 1 });
      expect(block?.sentBack).toEqual({ review: 0, checks: 1, pipeline: 0, total: 1 });
      expect(block?.money.total).toMatchObject({ usd: 2.425, tasksUsd: 2.125, plannerUsd: 0.3 });
      expect(block?.money.epic).toEqual({ usd: 2, ms: 88_200_000, finished: 1, subtasks: 1 });
      expect(block?.money.subtask).toEqual({ usd: 1.5, ms: 90_000, finished: 1 });
      expect(block?.time).toMatchObject({ finished: false, leftMs: 3_600_000 });
    });

    it('leaves out a family of no milestone, and the existing units figures as they were', () => {
      const reading = inMilestone();
      reading.runs = reading.runs.map((one) => ({ ...one, milestoneId: null }));
      const figures = counted(reading, 'all');
      expect(blockOf(figures)?.sentBack.total).toBe(0);
      expect(answerOf(figures).units).toEqual(answerOf(counted(inMilestone(), 'all')).units);
    });

    it('gives a task with no milestone no block, no active milestone and no time', () => {
      const reading = inMilestone();
      const before = counted(inMilestone(), 'all');
      reading.tasks.push(
        taskRow(9, 'running', {
          milestoneId: null,
          milestoneNumber: null,
          milestoneTitle: null,
          milestoneStatus: null,
        }),
      );
      const figures = counted(reading, 'all');

      expect([...figures.blocksByMilestone(NOW, READS).keys()]).toEqual([7, 8]);
      expect(figures.blocksByMilestone(NOW, READS)).toEqual(before.blocksByMilestone(NOW, READS));
      expect(answerOf(figures).milestones).toEqual(answerOf(before).milestones);
    });

    it('gives a milestone with no task rows a zero block, and a run the returns kept for its family', () => {
      const figures = counted(inMilestone(), 'all');
      expect(figures.blocksByMilestone(NOW, READS).get(8)?.tasks).toMatchObject({ total: 0, percent: 0 });
      expect(figures.sentBackOf('epic')).toBe(1);
      expect(figures.sentBackOf('other')).toBe(0);
      expect(figures.sentBackOf('unknown')).toBe(0);
    });

    it.each(RANGES)('a moved family changes its milestone as a fresh count does, range %s', (range) => {
      const figures = counted(inMilestone(), range);
      const after = inMilestone();
      const at = '2026-11-10T10:45:00.000Z';
      after.runs[2] = done(3, 'other', '2026-11-10T09:00:00.000Z', at, { milestoneId: 7 });
      after.doneRuns.push({ id: 3, state: 'done', mergeOutcome: merged(at), doneAt: at });
      after.loops.push(loop(3, 'review', '2026-11-10T10:00:00.000Z'), loop(3, 'pipeline', '2026-11-10T10:10:00.000Z'));
      after.steps.push(step(3, 0.75, '2026-11-10T10:00:00.000Z'));
      figures.moveFamilies(familyOf(after, 3), ['other']);
      expect(figures.blocksByMilestone(NOW, READS)).toEqual(counted(after, range).blocksByMilestone(NOW, READS));
    });

    it('moves a family to another milestone', () => {
      const figures = counted(inMilestone(), 'all');
      const after = inMilestone();
      after.runs[0] = { ...after.runs[0], milestoneId: 8 };
      after.runs[1] = { ...after.runs[1], milestoneId: 8 };
      figures.moveFamilies(familyOf(after, 1), ['epic']);
      expect(blockOf(figures)?.money.epic).toBeNull();
      expect(blockOf(figures)?.sentBack.total).toBe(0);
    });
  });
});
