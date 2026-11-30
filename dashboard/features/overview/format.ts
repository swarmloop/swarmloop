import type { OverviewPeriod, OverviewRange } from '@contract/api';
import { duration, money } from '../../lib/format/format';

/** A count for people: `950`, `1.2k`, `3.4M`. */
export function compactCount(value: number): string {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value).replace('K', 'k');
}

/** A share between 0 and 1 with one decimal: `86.2%`; `100%` only when the share is 1 (a share that rounds up to it reads `99.9%`). */
export function percent(share: number): string {
  if (share === 1) {
    return '100%';
  }
  const text = (share * 100).toFixed(1);
  return `${text === '100.0' ? '99.9' : text}%`;
}

/** A length of time; with hours the minutes have two digits: `12h 04m`. */
export function longDuration(ms: number): string {
  return duration(ms).replace(/^(\d+h) (\d)m$/, '$1 0$2m');
}

/** The returns of a run in words. Only a merged or done run says its returns were fixed. */
export function returnsWords(returns: number, finished: boolean): string {
  if (returns === 0) {
    return 'first pass';
  }
  if (!finished) {
    return returns === 1 ? '1 return' : `${returns} returns`;
  }
  return returns === 1 ? '1 return, fixed' : `${returns} returns, all fixed`;
}

/** The one monospace style of every figure of the Overview parts; the theme has no mono token. */
export const figureSx = { fontFamily: '"IBM Plex Mono", ui-monospace, monospace' } as const;

function tasks(count: number): string {
  return count === 1 ? '1 task' : `${count} tasks`;
}

/** `9 of 16 tasks merged`. */
export function tasksMergedWords(merged: number, total: number): string {
  return `${merged} of ${tasks(total)} merged`;
}

/** The period in one sentence: what merged, in which range, for how much, and how often work was sent back. */
export function periodSentence(period: OverviewPeriod, range: OverviewRange): string {
  const since = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(period.from));
  const when = { day: 'today', week: 'this week', '30d': 'in the last 30 days', all: `since ${since}` }[range];
  const times = period.returnsPerTask === 1 ? '1 time' : `${period.returnsPerTask} times`;
  return `${tasks(period.merged)} merged ${when} for ${money(period.usd)}. Reviewers, checks and CI sent work back ${times} per task.`;
}

/** `about 4 tasks inside`. */
export function epicSize(medianTasks: number): string {
  return `about ${tasks(medianTasks)} inside`;
}

/** `1 in 4`. */
export function oneIn(n: number): string {
  return `1 in ${n}`;
}

/** The share of `part` in `total` as a whole percent: `45%`; `0%` for an empty total. */
export function sharePercent(part: number, total: number): string {
  return total === 0 ? '0%' : `${Math.round((part / total) * 100)}%`;
}
