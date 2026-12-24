import type { DataSource } from 'typeorm';
import { HeldDays, heldDaysOf, localDayOf } from './held-days';

const held = (tzOffset: number, ...days: [string, string[]][]) => ({ tzOffset, days: new Map(days) });

describe('HeldDays', () => {
  it('gives the rows of the held days in order, an empty day included, and lists the days not held', () => {
    const days = new HeldDays<string>();
    days.hold(
      0,
      new Map([
        ['2026-11-04', ['a', 'b']],
        ['2026-11-06', []],
      ]),
      days.drops,
    );

    expect(days.held(0, ['2026-11-04', '2026-11-05', '2026-11-06'])).toEqual({
      rows: ['a', 'b'],
      missing: ['2026-11-05'],
    });
    expect(days.held(60, ['2026-11-04'])).toEqual({ rows: [], missing: ['2026-11-04'] });
  });

  it('gives the rows of a read that started before a drop, but holds nothing of it', () => {
    const days = new HeldDays<string>();
    const dropsAtStart = days.drops;
    days.drop('2026-11-04T10:00:00.000Z');

    days.hold(0, new Map([['2026-11-03', ['a']]]), dropsAtStart);
    days.holdEarliest('2026-11-03T00:00:00.000Z', dropsAtStart);

    expect(days.held(0, ['2026-11-03']).missing).toEqual(['2026-11-03']);
    expect(days.earliest()).toBeUndefined();
  });

  it('drops the local day of a quarter in every offset held and keeps the other days', () => {
    const days = new HeldDays<string>();
    const { tzOffset: west, days: westDays } = held(-60, ['2026-11-04', ['a']], ['2026-11-05', ['b']]);
    const { tzOffset: east, days: eastDays } = held(-345, ['2026-11-04', ['c']], ['2026-11-05', ['d']]);
    days.hold(west, westDays, 0);
    days.hold(east, eastDays, 0);

    // 18:30 UTC is 19:30 at +1:00 on the 4th and 00:15 at +5:45 on the 5th.
    days.drop('2026-11-04T18:30:00.000Z');

    expect(days.held(west, ['2026-11-04', '2026-11-05'])).toEqual({ rows: ['b'], missing: ['2026-11-04'] });
    expect(days.held(east, ['2026-11-04', '2026-11-05'])).toEqual({ rows: ['c'], missing: ['2026-11-05'] });
  });

  it('forgets the earliest quarter for a drop before it or any drop with no quarter, and keeps it for a later one', () => {
    const days = new HeldDays<string>();
    days.holdEarliest('2026-11-04T10:00:00.000Z', days.drops);

    days.drop('2026-11-04T10:15:00.000Z');
    expect(days.earliest()).toBe('2026-11-04T10:00:00.000Z');

    days.drop('2026-11-04T09:45:00.000Z');
    expect(days.earliest()).toBeUndefined();

    days.holdEarliest(null, days.drops);
    expect(days.earliest()).toBeNull();
    days.drop('2026-11-09T00:00:00.000Z');
    expect(days.earliest()).toBeUndefined();
  });
});

describe('heldDaysOf', () => {
  it('gives one copy for each data source, and a new data source starts empty', () => {
    const first = {} as DataSource;
    const second = {} as DataSource;
    heldDaysOf<string>(first).hold(0, new Map([['2026-11-04', ['a']]]), 0);

    expect(heldDaysOf<string>(first).held(0, ['2026-11-04']).rows).toEqual(['a']);
    expect(heldDaysOf<string>(second).held(0, ['2026-11-04']).rows).toEqual([]);
  });
});

describe('localDayOf', () => {
  it.each([
    [0, '2026-11-05'],
    [-330, '2026-11-05'],
    [-360, '2026-11-05'],
    [300, '2026-11-04'],
  ])('gives the local day at an offset of %i minutes', (tzOffset, day) => {
    expect(localDayOf(Date.parse('2026-11-05T01:00:00.000Z'), tzOffset)).toBe(day);
  });
});
