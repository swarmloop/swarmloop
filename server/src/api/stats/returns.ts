import type { StatsCiReturns, StatsReason } from '../../contract/api';
import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import { returnKindOf, type Counts } from '../../history/kept-figures/figure-writes';
import { reviewersOf } from '../../history/visits/loop-detail';

function ranked(counts: Map<string, number>): { name: string; returns: number }[] {
  return [...counts.entries()]
    .map(([name, returns]) => ({ name, returns }))
    .sort((a, b) => b.returns - a.returns || a.name.localeCompare(b.name));
}

/** The reasons as the bars show them: the largest first, the failed commands under the checks. */
function barsOf(reasons: Map<string, number>, commands: Map<string, number>): StatsReason[] {
  return ranked(reasons).map((reason) =>
    reason.name === 'checks' && commands.size > 0 ? { ...reason, commands: ranked(commands) } : reason,
  );
}

interface Returns {
  review: number;
  pipeline: number;
  kinds: { kind: string; returns: number }[];
  reasons: StatsReason[];
  ci: StatsCiReturns;
}

/** The counts of one kind of the quarter rows added key by key: their reasons or their CI returns. */
export function addedCounts(
  rows: Pick<QuarterRow, 'reasons' | 'ciReturns'>[],
  column: 'reasons' | 'ciReturns',
): Counts {
  const added: Counts = {};
  for (const row of rows) {
    for (const [key, count] of Object.entries(row[column])) added[key] = (added[key] ?? 0) + count;
  }
  return added;
}

const CI_JOB_PREFIX = 'job:';

/** The pipeline returns split by whether the checks had passed, from the kept counts of a CI return: `only`, `withChecks` and `job:<name>`. */
function ciOf(counts: Counts): StatsCiReturns {
  const jobs = new Map<string, number>();
  for (const [key, count] of Object.entries(counts)) {
    if (key.startsWith(CI_JOB_PREFIX)) jobs.set(key.slice(CI_JOB_PREFIX.length), count);
  }
  return { only: counts.only ?? 0, withChecks: counts.withChecks ?? 0, jobs: ranked(jobs) };
}

/** Returns by kind, by reason (one reviewer per entry) and the CI ones by whether the checks had passed, from the kept counts of the quarter rows. Per run they are the run's kept returns. */
export function returnsOf(quarters: Pick<QuarterRow, 'reasons' | 'ciReturns'>[]): Returns {
  const reasons = addedCounts(quarters, 'reasons');
  const kinds = keptKindsOf(reasons);
  return {
    review: kinds.get('review') ?? 0,
    pipeline: kinds.get('pipeline') ?? 0,
    kinds: ranked(kinds).map(({ name, returns }) => ({ kind: name, returns })),
    reasons: keptReasonsOf(reasons),
    ci: ciOf(addedCounts(quarters, 'ciReturns')),
  };
}

/** A kept reasons key: the loop counter and reason of a return, and the failed command of a checks return when it has one. */
function keptKeyOf(key: string): { counter: string; reason: string; command?: string } {
  const [counter, reason, command] = JSON.parse(key) as string[];
  return { counter, reason, ...(command === undefined ? {} : { command }) };
}

/** The returns of kept reasons by kind: the counts of the keys with no command, by the one rule that names a return's kind. */
export function keptKindsOf(reasons: Counts): Map<string, number> {
  const kinds = new Map<string, number>();
  for (const [key, count] of Object.entries(reasons)) {
    const { command, ...loop } = keptKeyOf(key);
    if (command === undefined) kinds.set(returnKindOf(loop), (kinds.get(returnKindOf(loop)) ?? 0) + count);
  }
  return kinds;
}

/**
 * The reasons of kept returns, as `returnsOf` gives them for the same loops: a key with no command counts its reviewers
 * or its kind, one with a command counts that command only.
 */
export function keptReasonsOf(reasons: Counts): StatsReason[] {
  const names = new Map<string, number>();
  const commands = new Map<string, number>();
  const add = (counts: Map<string, number>, name: string, count: number): void => {
    counts.set(name, (counts.get(name) ?? 0) + count);
  };
  for (const [key, count] of Object.entries(reasons)) {
    const { command, ...loop } = keptKeyOf(key);
    const kind = returnKindOf(loop);
    if (command !== undefined) add(commands, command, count);
    else if (kind === 'review') {
      const reviewers = reviewersOf(loop.reason);
      (reviewers.length > 0 ? reviewers : ['review']).forEach((name) => add(names, name, count));
    } else add(names, kind, count);
  }
  return barsOf(names, commands);
}
