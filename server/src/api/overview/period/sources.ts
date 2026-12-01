import type { OverviewReturnSource, StatsReason } from '../../../contract/api';
import { CODE_REVIEWERS, RETIRED_REVIEWERS } from '../../../contract/steps/steps';

/** The reasons of returnsOf that are not a reviewer: the required checks and the CI pipeline. */
const CHECK_SOURCES = [
  { reason: 'checks', name: 'Checks' },
  { reason: 'pipeline', name: 'CI' },
];

/**
 * What sent work back in the range, the largest first: Checks, CI and each reviewer of the code review, with a count of
 * 0 when nothing came from it. A retired reviewer shows under its own name, and only when it has returns in the range,
 * so the bars still add up. One return can name several reviewers.
 */
export function sourcesOf(reasons: StatsReason[]): OverviewReturnSource[] {
  const counts = new Map(reasons.map(({ name, returns }) => [name, returns]));
  const sources: OverviewReturnSource[] = [
    ...CHECK_SOURCES.map(({ reason, name }) => ({
      name,
      kind: 'check' as const,
      count: counts.get(reason) ?? 0,
      retired: false,
    })),
    ...CODE_REVIEWERS.map((name) => ({
      name,
      kind: 'reviewer' as const,
      count: counts.get(name) ?? 0,
      retired: false,
    })),
    ...RETIRED_REVIEWERS.map((name) => ({
      name,
      kind: 'reviewer' as const,
      count: counts.get(name) ?? 0,
      retired: true,
    })),
  ];
  return sources
    .filter((source) => !source.retired || source.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
