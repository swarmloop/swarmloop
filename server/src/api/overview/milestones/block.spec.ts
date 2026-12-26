import { countStatuses } from '../../../contract/steps/status-counts';
import type { SubtaskStatus } from '../../../contract/steps/subtask';
import { blockOf, sumBlocks } from './block';
import { emptySum, MICRO, type MilestoneSum } from './milestone-sums';
import type { OverviewTime } from '../../../contract/api';

const NOW = Date.parse('2026-11-10T08:00:00.000Z');
const TIME: OverviewTime = {
  startedAt: '2026-11-06T08:00:00.000Z',
  endAt: '2026-11-11T08:00:00.000Z',
  finished: false,
  elapsedMs: 4 * 86_400_000,
  leftMs: 86_400_000,
  percentOfTime: 80,
  noEstimate: null,
};

function sumOf(extra: Partial<MilestoneSum> = {}): MilestoneSum {
  return {
    ...emptySum(),
    kinds: { review: 3, checks: 2, pipeline: 1 },
    epics: { count: 2, usd: 9 * MICRO, ms: 300, timed: 2, subtasks: 5 },
    subtasks: { count: 4, usd: 2 * MICRO, ms: 400, timed: 4 },
    shape: { epics: 2, subtasks: 5 },
    ...extra,
  };
}

function block(statuses: SubtaskStatus[], sum = sumOf(), plannerUsd = 1.5) {
  const cost = { usd: 10 + plannerUsd, tasksUsd: 10, plannerUsd };
  return blockOf({ counts: countStatuses(statuses), sum, time: TIME, cost, repositories: 2 });
}

describe('blockOf', () => {
  it('counts the tasks, leaves skipped out, and gives the percent merged', () => {
    const { tasks } = block(['merged', 'merged', 'running', 'green', 'waiting', 'blocked', 'skipped']);
    expect(tasks).toEqual({
      merged: 2,
      running: 2,
      waiting: 2,
      total: 6,
      percent: 33,
      epics: 2,
      subtasks: 5,
      repositories: 2,
    });
    expect(block([]).tasks.percent).toBe(0);
  });

  it('gives the money tiles: the total with planners, and the averages of finished epics and subtasks', () => {
    expect(block(['merged']).money).toEqual({
      total: { usd: 11.5, tasksUsd: 10, plannerUsd: 1.5, ms: 4 * 86_400_000 },
      epic: { usd: 4.5, ms: 150, finished: 2, subtasks: 3 },
      subtask: { usd: 0.5, ms: 100, finished: 4 },
    });
  });

  it('has no epic or subtask tile with none finished', () => {
    const none = block(['merged'], sumOf({ epics: emptySum().epics, subtasks: emptySum().subtasks }));
    expect(none.money.epic).toBeNull();
    expect(none.money.subtask).toBeNull();
  });

  it('splits what was sent back by review, checks and pipeline', () => {
    expect(block(['merged']).sentBack).toEqual({ review: 3, checks: 2, pipeline: 1, total: 6 });
  });
});

describe('sumBlocks', () => {
  it('adds the counts and money over several milestones and recomputes the percent', () => {
    const one = block(['merged', 'running']);
    const two = block(['merged', 'merged', 'waiting', 'waiting']);
    const all = sumBlocks([one, two], 3, NOW);
    expect(all.tasks).toMatchObject({
      merged: 3,
      running: 1,
      waiting: 2,
      total: 6,
      percent: 50,
      epics: 4,
      subtasks: 10,
      repositories: 3,
    });
    expect(all.money.total).toMatchObject({ usd: 23, tasksUsd: 20, plannerUsd: 3 });
    expect(all.sentBack).toEqual({ review: 6, checks: 4, pipeline: 2, total: 12 });
  });

  it('weights the epic and subtask averages by their finished counts', () => {
    const cheap = block(['merged'], sumOf({ epics: { count: 1, usd: 2 * MICRO, ms: 100, timed: 1, subtasks: 1 } }));
    const dear = block(['merged'], sumOf({ epics: { count: 3, usd: 18 * MICRO, ms: 600, timed: 3, subtasks: 9 } }));
    const { money } = sumBlocks([cheap, dear], 2, NOW);
    expect(money.epic).toEqual({ usd: 5, ms: 175, finished: 4, subtasks: 3 });
    expect(money.subtask).toEqual({ usd: 0.5, ms: 100, finished: 8 });
  });

  it('runs its time from the earliest start to the latest end', () => {
    expect(sumBlocks([block(['merged']), block(['merged'])], 1, NOW).time).toMatchObject({
      startedAt: TIME.startedAt,
      endAt: TIME.endAt,
    });
  });
});
