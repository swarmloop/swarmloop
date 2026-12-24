import type { StatsShare } from '../../contract/api';
import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import { limitKey } from '../../history/kept-figures/figure-writes';
import { LIMIT_VISIT } from '../../history/visits/visit.repository';

/** The name of the effort share for a visit that ran at its runtime's default. */
export const RUNTIME_DEFAULT = 'runtime default';

/** Rows with agent work: a visit that ran an agent, or a spend. The others (branch, commit, pipeline watch) and the rows of returns and merges have none. */
export function agentStep(row: Pick<QuarterRow, 'agentVisits' | 'tokensIn' | 'usd'>): boolean {
  return row.agentVisits > 0 || row.tokensIn > 0 || row.usd > 0;
}

/** The launches of a row that ended on a provider limit. Their spend counts under the agent that hit them; they count as `limit`, not as a visit. */
export function limited(row: Pick<QuarterRow, 'limits'>): number {
  return row.limits[limitKey(LIMIT_VISIT.status, LIMIT_VISIT.killReason)] ?? 0;
}

export function share(rows: Map<string, StatsShare>, name: string, usd: number, tokens: number, count = 1): void {
  const entry = rows.get(name) ?? { name, usd: 0, tokens: 0, count: 0 };
  entry.usd += usd;
  entry.tokens += tokens;
  entry.count += count;
  rows.set(name, entry);
}

export function sortedShares(rows: Map<string, StatsShare>): StatsShare[] {
  return [...rows.values()]
    .filter((entry) => entry.usd > 0 || entry.tokens > 0)
    .map((entry) => ({ ...entry, usd: round(entry.usd) }))
    .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens || a.name.localeCompare(b.name));
}

export function round(usd: number): number {
  return Math.round(usd * 100) / 100;
}
