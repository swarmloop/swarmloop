import { isReturn, NON_RETURN_COUNTERS } from '../../history/visits/loop-detail';
import { localDay } from '../done-lately/local-day';
import { quarterOf, returnFigures } from '../../history/kept-figures/figure-writes';
import { bucketsOf, keptBucketsOf, localHour, spendGroupOf, totalOf, type CountedRows } from './counting';

const NO_ROWS: CountedRows = { steps: [], turns: [], doneRuns: [], loops: [] };
const WARSAW = -60;
const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });

function rows(extra: Partial<CountedRows>): CountedRows {
  return { ...NO_ROWS, ...extra };
}

function range(unit: 'hour' | 'day', tzOffset = 0) {
  return { from: '2026-11-09', to: '2026-11-10', tzOffset, unit };
}

describe('counting', () => {
  it('gives each range 24 hours a day or one bucket a day, in local time', () => {
    expect(bucketsOf(NO_ROWS, range('hour'))).toHaveLength(48);
    expect(bucketsOf(NO_ROWS, range('day')).map((bucket) => bucket.key)).toEqual(['2026-11-09', '2026-11-10']);
    expect(localHour('2026-11-09T23:30:00.000Z', WARSAW)).toBe('2026-11-10T00');
    expect(localHour('2026-11-09T23:30:00.000Z', 330)).toBe('2026-11-09T18');
  });

  it('counts a step at its finish and a turn at its end, and a day holds what its hours hold', () => {
    const data = rows({
      steps: [
        { usd: 1, finishedAt: '2026-11-09T23:30:00.000Z' },
        { usd: 2, finishedAt: '2026-11-10T08:10:00.000Z' },
      ],
      turns: [{ usd: 4, finishedAt: '2026-11-10T08:50:00.000Z' }],
      doneRuns: [{ id: 1, state: 'done', mergeOutcome: MERGED, doneAt: '2026-11-10T08:20:00.000Z' }],
      loops: [{ counter: 'review', createdAt: '2026-11-10T08:30:00.000Z' }],
    });

    const hours = bucketsOf(data, range('hour', WARSAW));
    const days = bucketsOf(data, range('day', WARSAW));

    expect(hours.find((bucket) => bucket.key === '2026-11-10T00')).toMatchObject({ usd: 1 });
    expect(hours.find((bucket) => bucket.key === '2026-11-10T09')).toEqual({
      key: '2026-11-10T09',
      usd: 6,
      returns: 1,
      merged: 1,
    });
    expect(days.map(({ key, usd }) => [key, usd])).toEqual([
      ['2026-11-09', 0],
      ['2026-11-10', 7],
    ]);
    expect(totalOf(hours)).toEqual(totalOf(days));
    expect(totalOf(days)).toEqual({ usd: 7, returns: 1, merged: 1 });
  });

  it.each([0, -330, -345, -60])(
    'gives from kept quarter rows at an offset of %i minutes the buckets the rows they were written from give',
    (tzOffset) => {
      const data = rows({
        steps: [
          { usd: 1, finishedAt: '2026-11-09T18:20:00.000Z' },
          { usd: 2, finishedAt: '2026-11-09T18:40:00.000Z' },
        ],
        turns: [{ usd: 4, finishedAt: '2026-11-10T08:50:00.000Z' }],
        doneRuns: [{ id: 1, state: 'done', mergeOutcome: MERGED, doneAt: '2026-11-10T08:20:00.000Z' }],
        loops: [
          { counter: 'review', createdAt: '2026-11-10T08:30:00.000Z' },
          { counter: 'merge-watch', createdAt: '2026-11-10T08:31:00.000Z' },
          { counter: 'checks', createdAt: '2026-11-09T18:45:00.000Z' },
        ],
      });
      // The writers' rows: a spend, a merge and a return each add to the quarter of their own time.
      const written = [
        ...[...data.steps, ...data.turns].map(({ usd, finishedAt }) => ({
          at: finishedAt,
          usd,
          merged: 0,
          returns: {},
        })),
        { at: '2026-11-10T08:20:00.000Z', usd: 0, merged: 1, returns: {} },
        ...data.loops.filter(isReturn).map(({ counter, createdAt }) => ({
          at: createdAt,
          usd: 0,
          merged: 0,
          returns: returnFigures({ counter, reason: 'r' }).returns ?? {},
        })),
      ];
      for (const unit of ['hour', 'day'] as const) {
        const window = { from: '2026-11-09', to: '2026-11-10', tzOffset, unit };
        const keyOf = unit === 'day' ? localDay : localHour;
        const quarters = written.map((row) => ({ ...row, key: keyOf(quarterOf(row.at), tzOffset) }));

        expect(keptBucketsOf(quarters, window)).toEqual(bucketsOf(data, window));
      }
    },
  );

  it('leaves out of the kept buckets a row of a day outside them', () => {
    const buckets = keptBucketsOf([{ key: '2026-11-01', usd: 5, merged: 1, returns: { review: 1 } }], {
      from: '2026-11-09',
      to: '2026-11-10',
      unit: 'day',
    });

    expect(totalOf(buckets)).toEqual({ usd: 0, returns: 0, merged: 0 });
  });

  it('counts a merge only for a run done with a merged outcome, at its done time', () => {
    const closed = JSON.stringify({ closed: { repo: 'r', by: null, at: '2026-11-10T09:00:00.000Z' } });
    const run = (mergeOutcome: string | null, state = 'done') => ({
      id: 1,
      state,
      mergeOutcome,
      doneAt: '2026-11-10T09:00:00.000Z',
    });

    const merges = (doneRuns: CountedRows['doneRuns']) => totalOf(bucketsOf(rows({ doneRuns }), range('day'))).merged;

    expect(merges([run(MERGED), run(MERGED)])).toBe(2);
    expect(merges([run(closed), run(null), run(MERGED, 'waiting')])).toBe(0);
  });

  it('leaves out of the returns the watches and the stall, which are no return of a step', () => {
    expect(['review', 'implement', 'pipeline', 'checks'].map((counter) => isReturn({ counter }))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(NON_RETURN_COUNTERS.map((counter) => isReturn({ counter }))).toEqual(NON_RETURN_COUNTERS.map(() => false));
  });

  it('puts every agent step in one group of the money, reviewers and planning apart', () => {
    expect(
      [
        'code-review',
        'code-review-code',
        'code-review-report',
        'requirements',
        'research',
        'plan',
        'plan-improve',
        'implement',
        'conflicts',
      ].map(spendGroupOf),
    ).toEqual(['reviewers', 'reviewers', 'reviewers', 'planning', 'planning', 'planning', 'planning', 'code', 'code']);
  });
});
