import { isReturn, NON_RETURN_COUNTERS } from '../../history/visits/loop-detail';
import { localDay } from '../../core/runtime/local-day';
import { quarterOf } from '../../history/kept-figures/figure-writes';
import { keptBucketsOf, localHour, spendGroupOf, totalOf } from './counting';

const WARSAW = -60;

type Written = { at: string; usd: number };

/** The rows the writers keep: a spend adds to the quarter of its own time. */
const spend = (at: string, usd: number): Written => ({ at, usd });

/** The kept quarter rows as the reader gives them: each with the local hour or day its start falls in. */
function quartersOf(written: Written[], tzOffset: number, unit: 'hour' | 'day') {
  const keyOf = unit === 'day' ? localDay : localHour;
  return written.map((row) => ({ ...row, key: keyOf(quarterOf(row.at), tzOffset) }));
}

function range(unit: 'hour' | 'day') {
  return { from: '2026-11-09', to: '2026-11-10', unit };
}

/** The buckets that hold any spend, by key. */
function filled(buckets: ReturnType<typeof keptBucketsOf>): Record<string, number> {
  return Object.fromEntries(buckets.filter(({ usd }) => usd > 0).map(({ key, usd }) => [key, usd]));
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
    ];

    const hours = keptBucketsOf(quartersOf(written, WARSAW, 'hour'), range('hour'));
    const days = keptBucketsOf(quartersOf(written, WARSAW, 'day'), range('day'));

    expect(hours.find((bucket) => bucket.key === '2026-11-10T00')).toEqual({ key: '2026-11-10T00', usd: 1 });
    expect(hours.find((bucket) => bucket.key === '2026-11-10T09')).toEqual({ key: '2026-11-10T09', usd: 6 });
    expect(days.map(({ key, usd }) => [key, usd])).toEqual([
      ['2026-11-09', 0],
      ['2026-11-10', 7],
    ]);
    expect(totalOf(hours)).toEqual(totalOf(days));
    expect(totalOf(days)).toEqual({ usd: 7 });
  });

  it.each([
    {
      tzOffset: 0,
      days: { '2026-11-09': 3, '2026-11-10': 4 },
      hours: { '2026-11-09T18': 3, '2026-11-10T08': 4 },
    },
    {
      tzOffset: -330,
      days: { '2026-11-09': 1, '2026-11-10': 6 },
      hours: { '2026-11-09T23': 1, '2026-11-10T00': 2, '2026-11-10T14': 4 },
    },
    {
      tzOffset: -345,
      days: { '2026-11-10': 7 },
      hours: { '2026-11-10T00': 3, '2026-11-10T14': 4 },
    },
    {
      tzOffset: -60,
      days: { '2026-11-09': 3, '2026-11-10': 4 },
      hours: { '2026-11-09T19': 3, '2026-11-10T09': 4 },
    },
  ])(
    'cuts the kept quarter rows at an offset of $tzOffset minutes into local hours and days',
    ({ tzOffset, days, hours }) => {
      // 18:15 UTC is local midnight at +5:45, and 18:30 UTC is local midnight at +5:30.
      const written = [
        spend('2026-11-09T18:20:00.000Z', 1),
        spend('2026-11-09T18:40:00.000Z', 2),
        spend('2026-11-10T08:50:00.000Z', 4),
      ];

      const byHour = keptBucketsOf(quartersOf(written, tzOffset, 'hour'), range('hour'));
      const byDay = keptBucketsOf(quartersOf(written, tzOffset, 'day'), range('day'));

      expect(byHour).toHaveLength(48);
      expect(byDay).toHaveLength(2);
      expect(filled(byHour)).toEqual(hours);
      expect(filled(byDay)).toEqual(days);
      expect(totalOf(byHour)).toEqual({ usd: 7 });
      expect(totalOf(byDay)).toEqual(totalOf(byHour));
    },
  );

  it('leaves out of the kept buckets a row of a day outside them', () => {
    const buckets = keptBucketsOf([{ key: '2026-11-01', usd: 5 }], {
      from: '2026-11-09',
      to: '2026-11-10',
      unit: 'day',
    });

    expect(totalOf(buckets)).toEqual({ usd: 0 });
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
