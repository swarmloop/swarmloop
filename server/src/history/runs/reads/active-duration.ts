export interface DurationPart {
  step: string;
  durationMs: number;
  stepStartedAt: string | null;
  startedAt: string;
  finishedAt: string;
  reportMs: number;
}

export function toDurationParts(
  stats: {
    id: number;
    step: string;
    durationMs: number;
    stepStartedAt: string | null;
    startedAt: string;
    finishedAt: string;
  }[],
  reportMs: ReadonlyMap<number, number>,
): DurationPart[] {
  return stats.map((stat) => ({
    step: stat.step,
    durationMs: stat.durationMs,
    stepStartedAt: stat.stepStartedAt,
    startedAt: stat.startedAt,
    finishedAt: stat.finishedAt,
    reportMs: stat.step === 'code-review' ? (reportMs.get(stat.id) ?? 0) : 0,
  }));
}

/**
 * Wall-clock time the steps ran. A code-review visit counts as its slowest reviewer plus the report,
 * or its own row when that is longer. Reviewers with no closed visit are left to the live clock.
 */
export function activeDurationMs(parts: DurationPart[]): number {
  const reviewers = parts.filter((part) => isReviewer(part.step));
  const claimed = new Set<DurationPart>();
  let total = 0;
  for (const part of parts) {
    if (isReviewer(part.step)) {
      continue;
    }
    if (part.step !== 'code-review') {
      total += part.durationMs;
      continue;
    }
    const wave = reviewers.filter((reviewer) => !claimed.has(reviewer) && sameWave(reviewer, part));
    for (const reviewer of wave) {
      claimed.add(reviewer);
    }
    const slowest = wave.reduce((max, reviewer) => Math.max(max, reviewer.durationMs), 0);
    total += Math.max(part.durationMs, slowest + part.reportMs);
  }
  return total;
}

function isReviewer(step: string): boolean {
  return step.startsWith('code-review-');
}

function sameWave(
  reviewer: Pick<DurationPart, 'stepStartedAt' | 'startedAt'>,
  visit: Pick<DurationPart, 'stepStartedAt' | 'startedAt' | 'finishedAt'>,
): boolean {
  if (visit.stepStartedAt || reviewer.stepStartedAt) {
    return reviewer.stepStartedAt === visit.stepStartedAt;
  }
  return reviewer.startedAt >= visit.startedAt && reviewer.startedAt <= visit.finishedAt;
}

/** A code-review row so far: the reviewers it claimed, as their slowest time. */
export interface ActiveWave {
  stepStartedAt: string | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  reportMs: number;
  slowest: number;
}

/** A reviewer visit that no code-review row has claimed yet. */
export interface UnclaimedReviewer {
  stepStartedAt: string | null;
  startedAt: string;
  durationMs: number;
}

/** What `activeDurationMs` needs from earlier visits, kept on the run's row; JSON-safe. */
export interface ActiveParts {
  /** One entry per code-review row so far, in row order. */
  waves: ActiveWave[];
  unclaimed: UnclaimedReviewer[];
}

export const EMPTY_ACTIVE_PARTS: ActiveParts = { waves: [], unclaimed: [] };

function waveMs(wave: ActiveWave): number {
  return Math.max(wave.durationMs, wave.slowest + wave.reportMs);
}

/**
 * The incremental form of `activeDurationMs`: the time one more visit adds to a run's active time, and the new parts.
 * Folding the visits in row order adds up to `activeDurationMs` of all of them.
 */
export function addActiveVisit(parts: ActiveParts, visit: DurationPart): { addedMs: number; parts: ActiveParts } {
  if (isReviewer(visit.step)) {
    return addReviewer(parts, visit);
  }
  if (visit.step !== 'code-review') {
    return { addedMs: visit.durationMs, parts };
  }
  const claimed = parts.unclaimed.filter((reviewer) => sameWave(reviewer, visit));
  const wave: ActiveWave = {
    stepStartedAt: visit.stepStartedAt,
    startedAt: visit.startedAt,
    finishedAt: visit.finishedAt,
    durationMs: visit.durationMs,
    reportMs: visit.reportMs,
    slowest: claimed.reduce((max, reviewer) => Math.max(max, reviewer.durationMs), 0),
  };
  return {
    addedMs: waveMs(wave),
    parts: {
      waves: [...parts.waves, wave],
      unclaimed: parts.unclaimed.filter((reviewer) => !claimed.includes(reviewer)),
    },
  };
}

function addReviewer(parts: ActiveParts, visit: DurationPart): { addedMs: number; parts: ActiveParts } {
  const index = parts.waves.findIndex((wave) => sameWave(visit, wave));
  if (index < 0) {
    const reviewer: UnclaimedReviewer = {
      stepStartedAt: visit.stepStartedAt,
      startedAt: visit.startedAt,
      durationMs: visit.durationMs,
    };
    return { addedMs: 0, parts: { ...parts, unclaimed: [...parts.unclaimed, reviewer] } };
  }
  const wave = parts.waves[index];
  const raised = { ...wave, slowest: Math.max(wave.slowest, visit.durationMs) };
  return {
    addedMs: waveMs(raised) - waveMs(wave),
    parts: { ...parts, waves: parts.waves.map((each, at) => (at === index ? raised : each)) },
  };
}
