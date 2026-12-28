import { describe, expect, it } from 'vitest';
import { dayMonth, hourLabel, spanInWords, tickSpan, wholeShare, wholeUsd } from './format';

describe('wholeUsd', () => {
  it('writes whole dollars with thousands separators', () => {
    expect(wholeUsd(0)).toBe('$0');
    expect(wholeUsd(86.4)).toBe('$86');
    expect(wholeUsd(7942.3)).toBe('$7,942');
  });
});

describe('dayMonth', () => {
  it('writes the day first, with the short English month', () => {
    expect(dayMonth('2026-12-24')).toBe('24 Dec');
    expect(dayMonth('2026-09-03')).toBe('3 Sep');
  });
});

describe('wholeShare', () => {
  it('writes a whole percent', () => {
    expect(wholeShare(34, 100)).toBe('34%');
    expect(wholeShare(0, 5)).toBe('0%');
  });

  it('reads a dash when there is no whole', () => {
    expect(wholeShare(3, 0)).toBe('—');
  });

  it('reads <1% for a part above zero that rounds to nothing', () => {
    expect(wholeShare(1, 500)).toBe('<1%');
  });

  it('reads 100% only when the part is the whole, and at most 99% below it', () => {
    expect(wholeShare(263, 263)).toBe('100%');
    expect(wholeShare(262, 263)).toBe('99%');
  });
});

describe('hourLabel', () => {
  it('writes the hour key as a clock time', () => {
    expect(hourLabel('03')).toBe('03:00');
  });
});

describe('spanInWords', () => {
  it('writes minutes under an hour', () => {
    expect(spanInWords(35 * 60_000)).toBe('35 minutes');
    expect(spanInWords(60_000)).toBe('1 minute');
  });

  it('writes whole hours from an hour up', () => {
    expect(spanInWords(29 * 3_600_000)).toBe('29 hours');
    expect(spanInWords(3_600_000)).toBe('1 hour');
  });
});

describe('tickSpan', () => {
  it('labels a duration axis, without a trailing zero minutes', () => {
    expect(tickSpan(0)).toBe('0');
    expect(tickSpan(30 * 60_000)).toBe('30 min');
    expect(tickSpan(3_600_000)).toBe('1 h');
    expect(tickSpan(90 * 60_000)).toBe('1 h 30 min');
  });
});
