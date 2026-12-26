import type { MilestoneRunFigures } from '../../../history/kept-figures/units/unit-reads';
import { emptySum, kindsOfQuarters, kindsOfTotals, MICRO, MilestoneSums } from './milestone-sums';

const quarter = (milestoneId: number | null, reasons: Record<string, number>) => ({ milestoneId, reasons });

const FIGURES: MilestoneRunFigures = {
  milestoneId: 1,
  epics: { count: 1, micro: 2 * MICRO, ms: 60_000, timed: 1, inside: 2 },
  subtasks: { count: 2, micro: 1.5 * MICRO, ms: 30_000, timed: 1, inside: 0 },
  shape: { epics: 1, subtasks: 2 },
};

describe('MilestoneSums', () => {
  it('sums the returns by kind it is given and what the database counted of the runs, for their milestone only', () => {
    const sums = MilestoneSums.from({
      kinds: new Map([
        [1, { review: 2, checks: 2, pipeline: 0 }],
        [2, { review: 0, checks: 0, pipeline: 4 }],
      ]),
      milestones: [FIGURES],
    });

    expect(sums.of(1)).toEqual({
      kinds: { review: 2, checks: 2, pipeline: 0 },
      epics: { count: 1, usd: 2 * MICRO, ms: 60_000, timed: 1, subtasks: 2 },
      subtasks: { count: 2, usd: 1.5 * MICRO, ms: 30_000, timed: 1 },
      shape: { epics: 1, subtasks: 2 },
    });
    expect(sums.of(2)).toEqual({ ...emptySum(), kinds: { review: 0, checks: 0, pipeline: 4 } });
    expect(sums.of(3)).toEqual(emptySum());
  });

  it('gives a milestone with figures and no returns zero returns', () => {
    const sums = MilestoneSums.from({ kinds: new Map(), milestones: [FIGURES] });

    expect(sums.of(1).kinds).toEqual({ review: 0, checks: 0, pipeline: 0 });
    expect(sums.of(1).shape).toEqual({ epics: 1, subtasks: 2 });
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
