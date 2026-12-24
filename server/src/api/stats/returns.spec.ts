import { returnFigures, type Counts } from '../../history/kept-figures/figure-writes';
import { keptKindsOf, keptReasonsOf, returnsOf } from './returns';

type Loop = Parameters<typeof returnsOf>[0][number];

const loop = (counter: string, reason: string, detail?: object): Loop => ({
  runId: 1,
  counter,
  reason,
  createdAt: '2026-11-10T08:00:00.000Z',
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

describe('keptReasonsOf', () => {
  it('gives the reasons returnsOf gives for the same loops, with the failed commands under the checks', () => {
    const returns = LOOPS.filter(({ counter }) => counter !== 'merge-watch');

    expect(keptReasonsOf(keptReasonsOfLoops(returns))).toEqual(returnsOf(returns).reasons);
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
  it('counts the returns by the kind returnsOf names them by, a failed command adding to none', () => {
    const returns = LOOPS.filter(({ counter }) => counter !== 'merge-watch');

    const kinds = keptKindsOf(keptReasonsOfLoops(returns));

    expect([...kinds].sort()).toEqual(
      returnsOf(returns)
        .kinds.map(({ kind, returns: count }) => [kind, count])
        .sort(),
    );
  });
});
