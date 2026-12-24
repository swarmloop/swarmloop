import type { UnitValues } from '../period/units';
import { emptySum, kindsOfQuarters, kindsOfTotals, MICRO, MilestoneSums } from './milestone-sums';

const quarter = (milestoneId: number | null, reasons: Record<string, number>) => ({ milestoneId, reasons });
const run = (id: number, parentRunId: number | null, milestoneId: number | null) => ({ id, parentRunId, milestoneId });

const UNITS: UnitValues = {
  epics: [{ usd: 2, tasksInside: 2, epicMs: 60_000, milestoneId: 1 }],
  tasks: [
    { usd: 1, workMs: 30_000, returns: 0, milestoneId: 1, ofEpic: true },
    { usd: 0.5, workMs: 0, returns: 1, milestoneId: 1, ofEpic: true },
    { usd: 4, workMs: 10_000, returns: 0, milestoneId: 1, ofEpic: false },
  ],
};

describe('MilestoneSums', () => {
  it('sums the returns by kind it is given, the merged units and the shape of its runs, for its milestone only', () => {
    const sums = MilestoneSums.from({
      kinds: new Map([
        [1, { review: 2, checks: 2, pipeline: 0 }],
        [2, { review: 0, checks: 0, pipeline: 4 }],
      ]),
      units: UNITS,
      runs: [run(1, null, 1), run(2, 1, 1), run(3, 1, 1), run(4, null, 1), run(5, null, 2)],
    });

    expect(sums.of(1)).toEqual({
      kinds: { review: 2, checks: 2, pipeline: 0 },
      epics: { count: 1, usd: 2 * MICRO, ms: 60_000, timed: 1, subtasks: 2 },
      subtasks: { count: 2, usd: 1.5 * MICRO, ms: 30_000, timed: 1 },
      shape: { epics: 1, subtasks: 2 },
    });
    expect(sums.of(2).kinds).toEqual({ review: 0, checks: 0, pipeline: 4 });
    expect(sums.of(3)).toEqual(emptySum());
  });

  it('adds a unit of no milestone to none, and a run with no subtask is no epic', () => {
    const sums = MilestoneSums.from({
      kinds: new Map(),
      units: { epics: [{ usd: 1, tasksInside: 1, epicMs: 1, milestoneId: null }], tasks: [] },
      runs: [run(1, null, null), run(2, null, 3)],
    });

    expect(sums.of(3).shape).toEqual({ epics: 0, subtasks: 0 });
    expect(sums.of(3).epics.count).toBe(0);
  });

  it('gives the same returns by kind from the reasons of quarter rows as from the kept totals of the milestones', () => {
    const reasons = {
      [JSON.stringify(['review', 'review_quality'])]: 2,
      [JSON.stringify(['implement', 'required checks failed'])]: 1,
      [JSON.stringify(['implement', 'something else'])]: 3,
      [JSON.stringify(['checks', 'lint'])]: 1,
      [JSON.stringify(['checks', 'lint', 'lint'])]: 1,
      [JSON.stringify(['pipeline', 'ci'])]: 4,
    };
    // What the writer of a return keeps by kind in the totals of the milestone for the same returns.
    const kinds = { review: 2, checks: 2, implement: 3, pipeline: 4 };

    expect(kindsOfQuarters([quarter(1, reasons), quarter(1, {}), quarter(null, reasons)])).toEqual(
      kindsOfTotals([{ scope: 'milestone:1', kinds }], [1, 2]),
    );
    expect(kindsOfTotals([{ scope: 'milestone:1', kinds }], [1, 2]).get(1)).toEqual({
      review: 2,
      checks: 2,
      pipeline: 4,
    });
  });
});
