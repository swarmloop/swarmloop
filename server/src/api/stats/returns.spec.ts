import { returnFigures, type Counts } from '../../history/kept-figures/figure-writes';
import { keptKindsOf, keptReasonsOf, returnsOf } from './returns';

type Loop = Parameters<typeof returnFigures>[0];

const loop = (counter: string, reason: string, detail?: object): Loop => ({
  counter,
  reason,
  detail: detail ? JSON.stringify(detail) : null,
});

/** What the loop writer adds to the reasons of a quarter row for each return, summed key by key. */
function keptReasonsOfLoops(loops: Loop[]): Counts {
  const reasons: Counts = {};
  for (const row of loops) {
    for (const [key, count] of Object.entries(returnFigures(row).reasons ?? {}))
      reasons[key] = (reasons[key] ?? 0) + count;
  }
  return reasons;
}

/** The reasons of LOOPS as the bars show them: the largest first, the failed commands under the checks. */
const REASONS = [
  {
    name: 'checks',
    returns: 2,
    commands: [
      { name: 'test', returns: 2 },
      { name: 'lint', returns: 1 },
    ],
  },
  { name: 'quality', returns: 2 },
  { name: 'pipeline', returns: 1 },
  { name: 'plan', returns: 1 },
  { name: 'review', returns: 1 },
  { name: 'security', returns: 1 },
];

const LOOPS: Loop[] = [
  loop('review', 'review_quality,review_security'),
  loop('review', 'review_quality'),
  loop('review', ''),
  loop('implement', 'required checks failed', { commands: ['lint', 'test'] }),
  loop('checks', 'tests', { commands: ['test'] }),
  loop('pipeline', 'ci', { ciOnly: true, jobs: ['unit'] }),
  loop('plan', 'weak plan'),
  loop('merge-watch', 'waiting'),
];

const KEPT = keptReasonsOfLoops(LOOPS.filter(({ counter }) => counter !== 'merge-watch'));

describe('keptReasonsOf', () => {
  it('gives the reasons of the kept counts, with the failed commands under the checks', () => {
    expect(keptReasonsOf(KEPT)).toEqual(REASONS);
  });

  it('counts a key with a command for that command only', () => {
    const reasons = {
      [JSON.stringify(['checks', 'lint'])]: 2,
      [JSON.stringify(['checks', 'lint', 'lint'])]: 2,
      [JSON.stringify(['checks', 'lint', 'build'])]: 1,
    };

    expect(keptReasonsOf(reasons)).toEqual([
      {
        name: 'checks',
        returns: 2,
        commands: [
          { name: 'lint', returns: 2 },
          { name: 'build', returns: 1 },
        ],
      },
    ]);
  });
});

describe('keptKindsOf', () => {
  it('counts the returns by the kind that names them, a failed command adding to none', () => {
    expect([...keptKindsOf(KEPT)].sort()).toEqual([
      ['checks', 2],
      ['pipeline', 1],
      ['plan', 1],
      ['review', 3],
    ]);
  });
});

describe('returnsOf', () => {
  const quarter = (loops: Loop[]) => ({
    reasons: keptReasonsOfLoops(loops),
    ciReturns: loops.reduce<Counts>((added, row) => {
      for (const [key, count] of Object.entries(returnFigures(row).ciReturns ?? {}))
        added[key] = (added[key] ?? 0) + count;
      return added;
    }, {}),
  });

  it('adds the kept counts of the quarter rows into kinds, reasons and the CI split', () => {
    const returns = returnsOf([
      quarter(LOOPS.slice(0, 3)),
      quarter(LOOPS.slice(3).filter(({ counter }) => counter !== 'merge-watch')),
    ]);

    expect(returns).toEqual({
      review: 3,
      pipeline: 1,
      kinds: [
        { kind: 'review', returns: 3 },
        { kind: 'checks', returns: 2 },
        { kind: 'pipeline', returns: 1 },
        { kind: 'plan', returns: 1 },
      ],
      reasons: REASONS,
      ci: { only: 1, withChecks: 0, jobs: [{ name: 'unit', returns: 1 }] },
    });
  });

  it('counts a pipeline return whose checks had passed apart from a CI-only one', () => {
    const returns = returnsOf([
      quarter([loop('pipeline', 'ci', { ciOnly: true, jobs: ['unit', 'lint'] }), loop('pipeline', 'ci')]),
    ]);

    expect(returns.ci).toEqual({
      only: 1,
      withChecks: 1,
      jobs: [
        { name: 'lint', returns: 1 },
        { name: 'unit', returns: 1 },
      ],
    });
  });

  it('gives nothing for no rows', () => {
    expect(returnsOf([])).toEqual({
      review: 0,
      pipeline: 0,
      kinds: [],
      reasons: [],
      ci: { only: 0, withChecks: 0, jobs: [] },
    });
  });
});
