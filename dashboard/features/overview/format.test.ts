import { describe, expect, it } from 'vitest';
import { compactCount, percent, returnsWords } from './index';
import { epicSize, longDuration, oneIn, periodSentence, sharePercent, tasksMergedWords } from './format';
import { overviewView } from '../../test/overview-fixtures';

describe('overview formats', () => {
  it('shortens counts', () => {
    expect(compactCount(950)).toBe('950');
    expect(compactCount(1234)).toBe('1.2k');
  });

  it('writes a share as a whole percent', () => {
    expect(percent(0.862)).toBe('86.2%');
    expect(percent(0.9999)).toBe('99.9%');
    expect(percent(1)).toBe('100%');
  });

  it('pads the minutes after hours', () => {
    expect(longDuration(12 * 3_600_000 + 4 * 60_000)).toBe('12h 04m');
    expect(longDuration(12 * 3_600_000 + 40 * 60_000)).toBe('12h 40m');
    expect(longDuration(5 * 60_000 + 3000)).toBe('5m 3s');
  });

  it('says the returns in words', () => {
    expect(returnsWords(0, true)).toBe('first pass');
    expect(returnsWords(1, true)).toBe('1 return, fixed');
    expect(returnsWords(2, true)).toBe('2 returns, all fixed');
    expect(returnsWords(2, false)).toBe('2 returns');
  });

  it('says the tasks merged and the size of an epic', () => {
    expect(tasksMergedWords(9, 16)).toBe('9 of 16 tasks merged');
    expect(tasksMergedWords(0, 1)).toBe('0 of 1 task merged');
    expect(epicSize(4)).toBe('about 4 tasks inside');
    expect(oneIn(4)).toBe('1 in 4');
  });

  it('writes a share of a total as a whole percent', () => {
    expect(sharePercent(14.3, 55.2)).toBe('26%');
    expect(sharePercent(0, 0)).toBe('0%');
  });

  it('writes the period in one sentence for each range', () => {
    const { period } = overviewView();
    const tail = 'for $55.20. Reviewers, checks and CI sent work back 1.4 times per task.';
    expect(periodSentence(period, 'day')).toBe(`22 tasks merged today ${tail}`);
    expect(periodSentence(period, 'week')).toBe(`22 tasks merged this week ${tail}`);
    expect(periodSentence(period, '30d')).toBe(`22 tasks merged in the last 30 days ${tail}`);
    const from = new Date(2026, 0, 1, 12).toISOString();
    expect(periodSentence({ ...period, from, merged: 1, returnsPerTask: 1 }, 'all')).toBe(
      '1 task merged since Jan 1 for $55.20. Reviewers, checks and CI sent work back 1 time per task.',
    );
  });
});
