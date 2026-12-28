import { PLANNER_STEP } from '../../../contract/steps/steps';
import { QUARTER_COUNTS, QUARTER_NUMBERS } from '../../../history/kept-figures/figure-writes';
import type { QuarterRow } from '../../../history/kept-figures/figure-reads';
import { backOf, checkCommandsOf, moneyBreakdown } from './breakdowns';

/** A quarter row with every figure at 0, overridden by `row`. */
function quarter(row: Partial<QuarterRow>): QuarterRow {
  const numbers = Object.fromEntries(QUARTER_NUMBERS.map((name) => [name, 0]));
  const counts = Object.fromEntries(QUARTER_COUNTS.map((name) => [name, {}]));
  return {
    backlogId: null,
    milestoneId: null,
    step: '',
    runtime: '',
    model: '',
    effort: '',
    at: '2026-11-05T10:00:00.000Z',
    key: '2026-11-05',
    ...numbers,
    ...counts,
    ...row,
  } as QuarterRow;
}

const reasonKey = (...parts: string[]) => JSON.stringify(parts);

describe('moneyBreakdown', () => {
  it('splits the spend into the four work groups, and by step, model, effort and agent largest first', () => {
    const money = moneyBreakdown([
      quarter({ step: 'implement', usd: 3, runtime: 'claude', model: 'opus', effort: 'high', agentVisits: 1 }),
      quarter({ step: 'plan', usd: 2, runtime: 'claude', model: 'sonnet', effort: 'low', agentVisits: 1 }),
      quarter({ step: 'code-review-report', usd: 1, runtime: 'codex', model: 'opus', effort: 'high', agentVisits: 1 }),
      quarter({ step: PLANNER_STEP, usd: 4, runtime: 'claude', model: '', effort: 'high' }),
      quarter({ step: 'branch', usd: 0, runtime: '' }),
    ]);

    expect(money.work).toEqual({ reviewers: 1, code: 3, planning: 2, backlogPlanner: 4 });
    expect(money.step).toEqual([
      { name: PLANNER_STEP, usd: 4 },
      { name: 'implement', usd: 3 },
      { name: 'plan', usd: 2 },
      { name: 'code-review-report', usd: 1 },
    ]);
    expect(money.effort).toEqual([
      { name: 'high', usd: 8 },
      { name: 'low', usd: 2 },
    ]);
    expect(money.model).toEqual([
      { name: 'opus', usd: 4 },
      { name: 'sonnet', usd: 2 },
    ]);
    expect(money.agent).toEqual([
      { name: 'claude', usd: 9 },
      { name: 'codex', usd: 1 },
    ]);
  });

  it('keeps every row of a list, with no fold into a remainder', () => {
    const rows = Array.from({ length: 10 }, (_, index) => quarter({ step: `step-${index}`, usd: index + 1 }));

    expect(moneyBreakdown(rows).step).toHaveLength(10);
  });

  it('names an effort a run ran at its runtime default when it named none', () => {
    const money = moneyBreakdown([quarter({ step: 'implement', usd: 2, effort: '', agentVisits: 1 })]);

    expect(money.effort).toEqual([{ name: 'runtime default', usd: 2 }]);
  });
});

describe('backOf', () => {
  const rows = [
    quarter({
      reasons: {
        [reasonKey('implement', 'required checks failed')]: 3,
        [reasonKey('implement', 'required checks failed', 'npm test')]: 2,
        [reasonKey('implement', 'required checks failed', 'npm run lint')]: 1,
        [reasonKey('review', 'review_quality')]: 1,
        [reasonKey('review', 'review_code')]: 1,
        [reasonKey('pipeline', 'pipeline failed')]: 3,
      },
      ciReturns: { only: 1, withChecks: 2, 'job:build': 2, 'job:e2e': 1 },
    }),
  ];

  it('lists each failed check command as one row, and every CI job', () => {
    const checks = checkCommandsOf(rows);
    const back = backOf(rows, checks);

    expect(back.checks).toEqual([
      { name: 'npm test', count: 2 },
      { name: 'npm run lint', count: 1 },
    ]);
    expect(back.ci).toEqual([
      { name: 'build', count: 2 },
      { name: 'e2e', count: 1 },
    ]);
    expect(back.ciPassedChecks).toBe(1);
  });

  it('keeps every check command and every CI job of a list of more than eight, with no fold', () => {
    const many = [
      quarter({
        reasons: {
          [reasonKey('implement', 'required checks failed')]: 45,
          ...Object.fromEntries(
            Array.from({ length: 9 }, (_, index) => [
              reasonKey('implement', 'required checks failed', `check ${index}`),
              index + 1,
            ]),
          ),
        },
        ciReturns: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`job:job-${index}`, index + 1])),
      }),
    ];
    const back = backOf(many, checkCommandsOf(many));

    expect(back.checks).toHaveLength(9);
    expect(back.checks[0]).toEqual({ name: 'check 8', count: 9 });
    expect(back.ci).toHaveLength(9);
    expect(back.ci[8]).toEqual({ name: 'job-0', count: 1 });
  });

  it('names the top check and CI job for their sources, and marks a retired reviewer', () => {
    const back = backOf(rows, checkCommandsOf(rows));
    const who = Object.fromEntries(back.who.map((source) => [source.name, source]));

    expect(who.Checks).toEqual({
      name: 'Checks',
      kind: 'check',
      retired: false,
      count: 3,
      top: { name: 'npm test', count: 2 },
    });
    expect(who.CI).toEqual({ name: 'CI', kind: 'check', retired: false, count: 3, top: { name: 'build', count: 2 } });
    expect(who.quality).toEqual({ name: 'quality', kind: 'reviewer', retired: true, count: 1, top: null });
    expect(who.requirements).toEqual({ name: 'requirements', kind: 'reviewer', retired: false, count: 0, top: null });
    expect(who.regressions).toBeUndefined();
  });
});
