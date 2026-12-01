import type { OverviewRange } from '../../contract/api';
import { MAX_TZ_OFFSET } from '../stats/stats';

export const OVERVIEW_RANGES: OverviewRange[] = ['day', 'week', '30d', 'all'];

/** Whether a client's `{range, tz}` names a range the Overview has and a whole time-zone offset in the allowed span. */
export function isOverviewQuery(query: unknown): query is { range: OverviewRange; tz: number } {
  const { range, tz } = (query ?? {}) as { range?: unknown; tz?: unknown };
  return (
    OVERVIEW_RANGES.some((known) => known === range) && Number.isInteger(tz) && Math.abs(tz as number) <= MAX_TZ_OFFSET
  );
}
