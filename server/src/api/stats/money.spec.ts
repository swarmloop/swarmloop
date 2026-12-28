import type { StatsReason } from '../../contract/api';
import { PLANNER_STEP } from '../../history/kept-figures/figure-writes';
import { moneyOf } from './money';
import { sourcesOf } from './sources';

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
