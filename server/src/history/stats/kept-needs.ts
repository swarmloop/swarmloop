const GB = 1024 ** 3;

/** The kinds of work whose need is kept: an agent, a setup, a check command and a project service. */
export type WorkKind = 'agent' | 'setup' | 'check' | 'service';

/** What one kept row is for: a repository and the step (an agent, a setup), check or service name. */
export interface WorkKey {
  repository: string;
  kind: WorkKind;
  name: string;
}

/** What a container of this work takes from the machine. */
export interface KeptNeed {
  memoryBytes: number;
  cpus: number;
}

/** The peak memory in bytes and the average CPU in percent that a kind of work showed in one visit. */
export interface WorkPeak {
  key: WorkKey;
  memPeak: number;
  cpuAvg: number;
}

/** How many visits of one kind of work a kept row remembers. */
export const KEPT_VISITS = 20;

/** The share of the kept visits whose peak the need stays over: 9 of 10. */
const KEPT_SHARE = 0.9;

const STARTING_CPUS = 1;

/** What work with no visit yet needs, by its kind; an agent that writes needs more than one that reads, plans or reviews. */
export const STARTING_NEEDS = {
  agentWrites: { memoryBytes: 3 * GB, cpus: STARTING_CPUS },
  agentReads: { memoryBytes: 0.3 * GB, cpus: STARTING_CPUS },
  check: { memoryBytes: 2 * GB, cpus: STARTING_CPUS },
  setup: { memoryBytes: 1.5 * GB, cpus: STARTING_CPUS },
  service: { memoryBytes: 1 * GB, cpus: STARTING_CPUS },
} as const;

/** The one identity of a key, for the held copy and for the keys of one visit. */
export function workKeyId(key: WorkKey): string {
  return [key.repository, key.kind, key.name].join('\u0000');
}

function startingNeed(key: WorkKey, writes: boolean): KeptNeed {
  if (key.kind === 'agent') return writes ? STARTING_NEEDS.agentWrites : STARTING_NEEDS.agentReads;
  return STARTING_NEEDS[key.kind];
}

/**
 * The need of a kind of work from its kept visits: the peak memory that 9 of 10 of them stayed under, and the mean of
 * their average CPU percentages in cores. With no kept visit the memory is the starting value of its kind, and with no
 * CPU average the starting CPU is.
 */
export function keptNeed(
  peaks: readonly number[],
  cpus: readonly number[] | undefined,
  key: WorkKey,
  writes: boolean,
): KeptNeed {
  const starting = startingNeed(key, writes);
  const sorted = [...peaks].sort((first, second) => first - second);
  const memoryBytes = sorted.length === 0 ? starting.memoryBytes : sorted[Math.ceil(KEPT_SHARE * sorted.length) - 1];
  const kept = cpus ?? [];
  const cores = kept.length === 0 ? starting.cpus : kept.reduce((sum, percent) => sum + percent, 0) / kept.length / 100;
  return { memoryBytes, cpus: cores };
}
