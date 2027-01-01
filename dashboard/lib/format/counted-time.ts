import type { OverviewTime } from '@contract/api';
import { useNow } from './use-now';

/** The sent time with the spans counted for `now` from its start and end: the server sends the times, the page clock moves them. */
function countedAt(time: OverviewTime, now: number, paused: boolean): OverviewTime {
  if (time.startedAt === null) return time;
  const started = Date.parse(time.startedAt);
  if (time.finished) {
    const elapsedMs = time.endAt === null ? null : Math.max(0, Date.parse(time.endAt) - started);
    return { ...time, elapsedMs };
  }
  const elapsedMs = Math.max(0, now - started);
  if (time.endAt === null || time.noEstimate !== null) return { ...time, elapsedMs, leftMs: null, percentOfTime: null };
  const leftMs = paused && time.leftMs !== null ? time.leftMs : Math.max(0, Date.parse(time.endAt) - now);
  const total = elapsedMs + leftMs;
  return { ...time, elapsedMs, leftMs, percentOfTime: total === 0 ? 100 : Math.round((elapsedMs / total) * 100) };
}

/**
 * The sent time of a milestone with its elapsed time, time left and percent counted on with the page clock. In a paused
 * backlog the time left stays as sent, and the elapsed time and percent go on.
 */
export function useCountedTime(time: OverviewTime, paused: boolean): OverviewTime {
  return countedAt(time, useNow(), paused);
}
