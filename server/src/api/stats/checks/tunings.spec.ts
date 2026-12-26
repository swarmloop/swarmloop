import type { TuningMerge, WindowRun } from '../../../history/checks-figures/period-reads';
import { tuningsOf } from './tunings';

const MERGED = '2026-12-22T12:00:00.000Z';
const HOUR = 60 * 60 * 1000;
const at = (hours: number): string => new Date(Date.parse(MERGED) + hours * HOUR).toISOString();
const finished = (hours: number, checksMs: number, ciMs: number): WindowRun => ({ doneAt: at(hours), checksMs, ciMs });
const tuning: TuningMerge = { key: 'PROJ-1', title: 'Cut the checks', doneAt: MERGED };

describe('tuningsOf', () => {
  it('gives the medians of checks and CI of the runs before and after the merge, each apart, and counts the runs after', () => {
    const windowRuns = [
      finished(-30, 999, 999),
      finished(-20, 600_000, 900_000),
      finished(-2, 800_000, 1_100_000),
      finished(1, 100_000, 300_000),
      finished(5, 200_000, 500_000),
      finished(23, 300_000, 400_000),
      finished(25, 999, 999),
    ];
    expect(tuningsOf({ tunings: [tuning], windowRuns })).toEqual([
      {
        key: 'PROJ-1',
        title: 'Cut the checks',
        mergedAt: MERGED,
        before: { checksMs: 700_000, ciMs: 1_000_000 },
        after: { checksMs: 200_000, ciMs: 400_000 },
        runsAfter: 3,
      },
    ]);
  });

  it('leaves a window with no run null, counts no run after, and keeps each tuning to its own windows', () => {
    const other: TuningMerge = { key: 'PROJ-2', title: null, doneAt: at(-100) };
    const windowRuns = [finished(-101, 60_000, 120_000), finished(2, 10_000, 20_000)];
    const [first, second] = tuningsOf({ tunings: [tuning, other], windowRuns });
    expect(first.before).toEqual({ checksMs: null, ciMs: null });
    expect(first.runsAfter).toBe(1);
    expect(second.title).toBe('PROJ-2');
    expect(second.before).toEqual({ checksMs: 60_000, ciMs: 120_000 });
    expect(second.after).toEqual({ checksMs: null, ciMs: null });
    expect(second.runsAfter).toBe(0);
  });
});
