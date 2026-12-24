import type { StatsCiReturns, StatsReason } from '../../contract/api';
import { returnKindOf, type Counts } from '../../history/kept-figures/figure-writes';
import type { StatsRows } from '../../history/stats/stats.repository';
import { isReturn, readLoopDetail, reviewersOf } from '../../history/visits/loop-detail';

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
  byRun: Map<number, number>;
  review: number;
  pipeline: number;
  kinds: { kind: string; returns: number }[];
  reasons: StatsReason[];
  ci: StatsCiReturns;
}

/** Returns: by run, by kind, by reason (one reviewer per entry) and the CI ones by whether the checks had passed. The buckets count them in counting.ts. */
export function returnsOf(loops: StatsRows['loops']): Returns {
  const byRun = new Map<number, number>();
  const kinds = new Map<string, number>();
  const reasons = new Map<string, number>();
  const commands = new Map<string, number>();
  const ciJobs = new Map<string, number>();
  const ci: StatsCiReturns = { only: 0, withChecks: 0, jobs: [] };
  const count = (counts: Map<string, number>, name: string): void => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const loop of loops.filter(isReturn)) {
    byRun.set(loop.runId, (byRun.get(loop.runId) ?? 0) + 1);
    const kind = returnKindOf(loop);
    const detail = readLoopDetail(loop.detail);
    count(kinds, kind);
    if (kind === 'review') {
      const reviewers = reviewersOf(loop.reason);
      (reviewers.length > 0 ? reviewers : ['review']).forEach((name) => count(reasons, name));
      continue;
    }
    count(reasons, kind);
    (kind === 'checks' ? (detail.commands ?? []) : []).forEach((name) => count(commands, name));
    if (kind === 'pipeline') {
      if (detail.ciOnly) {
        ci.only += 1;
        (detail.jobs ?? []).forEach((name) => count(ciJobs, name));
      } else {
        ci.withChecks += 1;
      }
    }
  }
  return {
    byRun,
    review: kinds.get('review') ?? 0,
    pipeline: kinds.get('pipeline') ?? 0,
    kinds: ranked(kinds).map(({ name, returns }) => ({ kind: name, returns })),
    reasons: barsOf(reasons, commands),
    ci: { ...ci, jobs: ranked(ciJobs) },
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
