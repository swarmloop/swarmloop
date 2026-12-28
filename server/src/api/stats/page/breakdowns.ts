import type { StatsPage, StatsShare } from '../../../contract/views/stats';
import type { QuarterRow } from '../../../history/kept-figures/figure-reads';
import { agentStep, RUNTIME_DEFAULT, share, sortedShares } from '../groups';
import { moneyOf } from '../money';
import { returnsOf } from '../returns';
import { sourcesOf } from '../sources';

type Named = { name: string; usd: number };
type Counted = { name: string; count: number };
type Back = StatsPage['back'];

/** The spend of the rows `keep` takes, by the name `of` gives each row, the largest first; a name with no spend is left out. */
function spendBy(rows: QuarterRow[], keep: (row: QuarterRow) => boolean, of: (row: QuarterRow) => string): Named[] {
  const shares = new Map<string, StatsShare>();
  for (const row of rows) {
    if (keep(row)) share(shares, of(row), row.usd, 0);
  }
  return sortedShares(shares)
    .filter((entry) => entry.usd > 0)
    .map(({ name, usd }) => ({ name, usd }));
}

/** The money of the rows: the four work groups, and the spend by step, model, effort and agent. */
export function moneyBreakdown(rows: QuarterRow[]): StatsPage['money'] {
  return {
    work: moneyOf(rows),
    step: spendBy(rows, agentStep, (row) => row.step),
    model: spendBy(
      rows,
      (row) => row.model !== '',
      (row) => row.model,
    ),
    effort: spendBy(rows, agentStep, (row) => row.effort || RUNTIME_DEFAULT),
    agent: spendBy(
      rows,
      (row) => row.runtime !== '',
      (row) => row.runtime,
    ),
  };
}

/** The commands the checks of the rows failed on, each with its count of returns, the most first. */
export function checkCommandsOf(rows: QuarterRow[]): Counted[] {
  const checks = returnsOf(rows).reasons.find((reason) => reason.name === 'checks');
  return (checks?.commands ?? []).map(({ name, returns }) => ({ name, count: returns }));
}

/** The check or CI job a source's top entry names: the first of its list, for Checks and CI only. */
function topOf(name: string, checks: Counted[], ci: Counted[]): Counted | null {
  if (name === 'Checks') return checks[0] ?? null;
  if (name === 'CI') return ci[0] ?? null;
  return null;
}

/**
 * What sent work back in the rows: who (each source with its count, a retired reviewer marked as retired), the checks by
 * command, every CI job, and the CI returns that came after every check had passed. `checks` are the named checks.
 */
export function backOf(rows: QuarterRow[], checks: Counted[]): Back {
  const returns = returnsOf(rows);
  const ci = returns.ci.jobs.map(({ name, returns: count }) => ({ name, count }));
  return {
    who: sourcesOf(returns.reasons).map(({ name, retired, count }) => ({
      name,
      retired,
      count,
      top: topOf(name, checks, ci),
    })),
    checks,
    ci,
    ciPassedChecks: returns.ci.only,
  };
}
