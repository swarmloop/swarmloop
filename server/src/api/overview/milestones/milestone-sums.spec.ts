import type { FamilyContribution } from '../figures/family-figures';
import { MilestoneSums } from './milestone-sums';

function family(milestoneId: number | null, extra: Partial<FamilyContribution> = {}): FamilyContribution {
  return {
    milestoneId,
    usd: 3_000_000,
    kinds: { review: 2, checks: 1, pipeline: 0 },
    milestoneUnits: {
      epics: [{ usd: 2_000_000, ms: 60_000, subtasks: 2 }],
      subtasks: [
        { usd: 1_000_000, ms: 30_000 },
        { usd: 500_000, ms: 0 },
      ],
    },
    shape: { epics: 1, subtasks: 2 },
    ...extra,
  } as FamilyContribution;
}

describe('MilestoneSums', () => {
  it('adds a family to its milestone only', () => {
    const sums = new MilestoneSums();
    sums.move(family(1), 1);
    expect(sums.of(1)).toEqual({
      usd: 3_000_000,
      kinds: { review: 2, checks: 1, pipeline: 0 },
      epics: { count: 1, usd: 2_000_000, ms: 60_000, timed: 1, subtasks: 2 },
      subtasks: { count: 2, usd: 1_500_000, ms: 30_000, timed: 1 },
      shape: { epics: 1, subtasks: 2 },
    });
    expect(sums.of(2).usd).toBe(0);
  });

  it('moves with its milestone when the family changes', () => {
    const sums = new MilestoneSums();
    const before = family(1);
    sums.move(before, 1);
    sums.move(family(2), 1);
    sums.move(before, -1);
    sums.move(
      family(1, {
        kinds: { review: 0, checks: 0, pipeline: 4 },
        milestoneUnits: { epics: [], subtasks: [] },
        shape: { epics: 0, subtasks: 0 },
      }),
      1,
    );
    expect(sums.of(1)).toMatchObject({
      kinds: { review: 0, checks: 0, pipeline: 4 },
      epics: { count: 0 },
      subtasks: { count: 0, timed: 0 },
    });
    expect(sums.of(2).kinds.review).toBe(2);
  });

  it('adds a family with no milestone to none, and keeps no entry for what is taken out', () => {
    const sums = new MilestoneSums();
    sums.move(family(null), 1);
    sums.move(family(1), 1);
    sums.move(family(1), -1);
    expect(sums.of(1)).toEqual(new MilestoneSums().of(1));
  });
});
