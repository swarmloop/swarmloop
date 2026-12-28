import { isReturn, NON_RETURN_COUNTERS } from '../../history/visits/loop-detail';
import { localDay } from '../../core/runtime/local-day';
import { quarterOf, returnFigures } from '../../history/kept-figures/figure-writes';
import { keptBucketsOf, localHour, spendGroupOf, totalOf } from './counting';

const WARSAW = -60;

type Written = { at: string; usd: number; merged: number; returns: Record<string, number> };

/** The rows the writers keep: a spend, a merge and a return each add to the quarter of their own time. */
const spend = (at: string, usd: number): Written => ({ at, usd, merged: 0, returns: {} });
const merge = (at: string): Written => ({ at, usd: 0, merged: 1, returns: {} });
const back = (at: string, counter: string): Written => ({
  at,
  usd: 0,
  merged: 0,
  returns: returnFigures({ counter, reason: 'r' }).returns ?? {},
});

/** The kept quarter rows as the reader gives them: each with the local hour or day its start falls in. */
function quartersOf(written: Written[], tzOffset: number, unit: 'hour' | 'day') {
  const keyOf = unit === 'day' ? localDay : localHour;
  return written.map((row) => ({ ...row, key: keyOf(quarterOf(row.at), tzOffset) }));
}

function range(unit: 'hour' | 'day') {
  return { from: '2026-11-09', to: '2026-11-10', unit };
}

/** The buckets that hold anything, by key. */
function filled(
  buckets: ReturnType<typeof keptBucketsOf>,
): Record<string, { usd: number; returns: number; merged: number }> {
  return Object.fromEntries(
    buckets
      .filter(({ usd, returns, merged }) => usd + returns + merged > 0)
      .map(({ key, ...figures }) => [key, figures]),
  );
}

describe('counting', () => {
  it('gives each range 24 hours a day or one bucket a day, in local time', () => {
    expect(keptBucketsOf([], range('hour'))).toHaveLength(48);
    expect(keptBucketsOf([], range('day')).map((bucket) => bucket.key)).toEqual(['2026-11-09', '2026-11-10']);
    expect(localHour('2026-11-09T23:30:00.000Z', WARSAW)).toBe('2026-11-10T00');
    expect(localHour('2026-11-09T23:30:00.000Z', 330)).toBe('2026-11-09T18');
  });

  it('counts a step at its finish and a turn at its end, and a day holds what its hours hold', () => {
    const written = [
      spend('2026-11-09T23:30:00.000Z', 1),
      spend('2026-11-10T08:10:00.000Z', 2),
      spend('2026-11-10T08:50:00.000Z', 4),
      merge('2026-11-10T08:20:00.000Z'),
      back('2026-11-10T08:30:00.000Z', 'review'),
    ];

    const hours = keptBucketsOf(quartersOf(written, WARSAW, 'hour'), range('hour'));
    const days = keptBucketsOf(quartersOf(written, WARSAW, 'day'), range('day'));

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

  const figures = (usd: number, returns: number, merged: number) => ({ usd, returns, merged });

  it.each([
    {
      tzOffset: 0,
      days: { '2026-11-09': figures(3, 1, 0), '2026-11-10': figures(4, 1, 1) },
      hours: { '2026-11-09T18': figures(3, 1, 0), '2026-11-10T08': figures(4, 1, 1) },
    },
    {
      tzOffset: -330,
      days: { '2026-11-09': figures(1, 0, 0), '2026-11-10': figures(6, 2, 1) },
      hours: {
        '2026-11-09T23': figures(1, 0, 0),
        '2026-11-10T00': figures(2, 1, 0),
        '2026-11-10T13': figures(0, 0, 1),
        '2026-11-10T14': figures(4, 1, 0),
      },
    },
    {
      tzOffset: -345,
      days: { '2026-11-10': figures(7, 2, 1) },
      hours: { '2026-11-10T00': figures(3, 1, 0), '2026-11-10T14': figures(4, 1, 1) },
    },
    {
      tzOffset: -60,
      days: { '2026-11-09': figures(3, 1, 0), '2026-11-10': figures(4, 1, 1) },
      hours: { '2026-11-09T19': figures(3, 1, 0), '2026-11-10T09': figures(4, 1, 1) },
    },
  ])(
    'cuts the kept quarter rows at an offset of $tzOffset minutes into local hours and days',
    ({ tzOffset, days, hours }) => {
      // 18:15 UTC is local midnight at +5:45, and 18:30 UTC is local midnight at +5:30.
      const written = [
        spend('2026-11-09T18:20:00.000Z', 1),
        spend('2026-11-09T18:40:00.000Z', 2),
        spend('2026-11-10T08:50:00.000Z', 4),
        merge('2026-11-10T08:20:00.000Z'),
        back('2026-11-10T08:30:00.000Z', 'review'),
        back('2026-11-09T18:45:00.000Z', 'checks'),
      ];

      const byHour = keptBucketsOf(quartersOf(written, tzOffset, 'hour'), range('hour'));
      const byDay = keptBucketsOf(quartersOf(written, tzOffset, 'day'), range('day'));

      expect(byHour).toHaveLength(48);
      expect(byDay).toHaveLength(2);
      expect(filled(byHour)).toEqual(hours);
      expect(filled(byDay)).toEqual(days);
      expect(totalOf(byHour)).toEqual({ usd: 7, returns: 2, merged: 1 });
      expect(totalOf(byDay)).toEqual(totalOf(byHour));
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
