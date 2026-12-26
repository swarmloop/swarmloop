import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  aboutSpan,
  cores,
  dayLabel,
  hoursMinutes,
  localDay,
  memory,
  minutesTenths,
  plural,
  relative,
  spanWords,
  tokens,
  weekdayTime,
} from './format.ts';

describe('hoursMinutes', () => {
  it('reads hours and minutes, minutes alone, and under a minute', () => {
    assert.equal(hoursMinutes(6 * 3_600_000 + 13 * 60_000), '6 h 13 min');
    assert.equal(hoursMinutes(120 * 3_600_000), '120 h 0 min');
    assert.equal(hoursMinutes(27 * 60_000), '27 min');
    assert.equal(hoursMinutes(59_000), 'under 1 min');
  });
});

describe('minutesTenths', () => {
  it('reads minutes with one decimal', () => {
    assert.equal(minutesTenths(378_000), '6.3 min');
    assert.equal(minutesTenths(12_000), '0.2 min');
    assert.equal(minutesTenths(1_278_000), '21.3 min');
    assert.equal(minutesTenths(0), '0.0 min');
  });
});

describe('plural', () => {
  it('gives the singular for one and the plural for every other count', () => {
    assert.equal(plural(1, 'task', 'tasks'), 'task');
    assert.equal(plural(0, 'task', 'tasks'), 'tasks');
    assert.equal(plural(2, 'task', 'tasks'), 'tasks');
    assert.equal(plural(14, 'repository', 'repositories'), 'repositories');
  });
});

describe('tokens', () => {
  it('shows an integer under 1,000 and the nearest thousand as k', () => {
    assert.equal(tokens(0), '0');
    assert.equal(tokens(999), '999');
    assert.equal(tokens(1000), '1k');
    assert.equal(tokens(1499), '1k');
    assert.equal(tokens(1500), '2k');
    assert.equal(tokens(777_326), '777k');
    assert.equal(tokens(999_499), '999k');
  });

  it('shows one decimal million and drops a trailing .0', () => {
    assert.equal(tokens(999_500), '1M');
    assert.equal(tokens(1_000_000), '1M');
    assert.equal(tokens(1_200_000), '1.2M');
    assert.equal(tokens(1_050_000), '1.1M');
    assert.equal(tokens(2_000_000), '2M');
  });
});

describe('relative and dayLabel', () => {
  const now = new Date(2026, 10, 12, 15, 0, 0);
  const at = (month: number, day: number, hour: number, minute = 0): string =>
    new Date(2026, month, day, hour, minute).toISOString();

  it('reads now, minutes and hours on the same day', () => {
    assert.equal(relative(new Date(2026, 10, 12, 14, 59, 30).toISOString(), now), 'now');
    assert.equal(relative(at(10, 12, 14, 57), now), '3m');
    assert.equal(relative(at(10, 12, 13, 0), now), '2h');
  });

  it('reads yesterday and an older day by calendar day', () => {
    assert.equal(relative(at(10, 11, 23, 0), now), 'yesterday');
    assert.equal(relative(at(10, 9, 9), now), 'Nov 9');
    const early = new Date(2026, 10, 12, 0, 5);
    assert.equal(relative(at(10, 11, 23, 50), early), 'yesterday');
  });

  it('returns an invalid time as it is', () => {
    assert.equal(relative('soon', now), 'soon');
    assert.equal(dayLabel('soon', now), 'soon');
  });

  it('labels a day', () => {
    assert.equal(dayLabel(at(10, 12, 1), now), 'Today');
    assert.equal(dayLabel(at(10, 11, 23, 59), now), 'Yesterday');
    assert.equal(dayLabel(at(10, 10, 12), now), 'Nov 10');
  });
});

describe('cores', () => {
  it('is percent of one core divided by 100 with one decimal', () => {
    assert.equal(cores(262), '2.6');
    assert.equal(cores(680), '6.8');
    assert.equal(cores(0), '0.0');
  });
});

describe('memory', () => {
  const mb = 1024 * 1024;

  it('reads KB below one megabyte', () => {
    assert.equal(memory(512 * 1024), '512 KB');
  });

  it('reads MB below 1024 MB with at most one decimal', () => {
    assert.equal(memory(900.3 * mb), '900.3 MB');
    assert.equal(memory(1.5 * mb), '1.5 MB');
    assert.equal(memory(200 * mb), '200 MB');
  });

  it('reads GB from 1024 MB up with at most one decimal', () => {
    assert.equal(memory(1024 * mb), '1 GB');
    assert.equal(memory(4107.3 * mb), '4 GB');
    assert.equal(memory(1536 * mb), '1.5 GB');
    assert.equal(memory(1023.96 * mb), '1 GB');
    assert.equal(memory(1023.9 * mb), '1023.9 MB');
  });
});

describe('localDay', () => {
  it('writes the local day with a zero-padded month and day', () => {
    assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
    assert.equal(localDay(new Date(2026, 10, 12, 0, 1)), '2026-11-12');
  });
});

describe('spanWords', () => {
  it('writes hours and zero-padded minutes', () => {
    assert.equal(spanWords(24 * 3_600_000 + 7 * 60_000), '24 h 07 min');
    assert.equal(spanWords(2 * 3_600_000 + 33 * 60_000), '2 h 33 min');
    assert.equal(spanWords(3_600_000), '1 h 00 min');
  });

  it('writes minutes alone below an hour, and under 1 min below a minute', () => {
    assert.equal(spanWords(27 * 60_000), '27 min');
    assert.equal(spanWords(59_000), 'under 1 min');
  });
});

describe('aboutSpan', () => {
  it('rounds down to whole hours from one hour up', () => {
    assert.equal(aboutSpan(10 * 3_600_000 + 5 * 60_000), '10 h');
    assert.equal(aboutSpan(3_600_000), '1 h');
  });

  it('writes less than an hour as spanWords does', () => {
    assert.equal(aboutSpan(27 * 60_000), '27 min');
    assert.equal(aboutSpan(30_000), 'under 1 min');
  });
});

describe('weekdayTime', () => {
  it('writes the weekday and the 24-hour time in the viewer time', () => {
    assert.equal(weekdayTime(new Date(2026, 11, 14, 20, 3).toISOString()), 'Mon 20:03');
    assert.equal(weekdayTime(new Date(2026, 11, 16, 6, 15).toISOString()), 'Wed 06:15');
    assert.equal(weekdayTime(new Date(2026, 11, 16, 0, 5).toISOString()), 'Wed 00:05');
  });

  it('returns a time that is no time as it is', () => {
    assert.equal(weekdayTime('not a time'), 'not a time');
  });
});
