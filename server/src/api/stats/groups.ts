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

/** Adds dollars to the share of `name`. */
export function share(rows: Map<string, number>, name: string, usd: number): void {
  rows.set(name, (rows.get(name) ?? 0) + usd);
}

/** The shares with dollars above 0 once rounded to cents, the largest first and then by name. */
export function sortedShares(rows: Map<string, number>): { name: string; usd: number }[] {
  return [...rows.entries()]
    .map(([name, usd]) => ({ name, usd: round(usd) }))
    .filter(({ usd }) => usd > 0)
    .sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name));
}

export function round(usd: number): number {
  return Math.round(usd * 100) / 100;
}
