import type { Logger } from '@nestjs/common';
import type { ConnectionsService } from '../../auth/connections/connections.service';
import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { agentsFor } from '../../config/agents/agents';
import type { AppConfig } from '../../config/env/env';
import type { RunEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import type { CooldownKey } from '../../history/waits/runtime-cooldown.repository';
import { cooldownKeysOf } from '../../steps/shared/limits/limit-failover';

/** What the pass needs to read the cooldown keys of the runs that wait on a cooldown. */
interface KeyReaders {
  config: AppConfig;
  runs: RunRepository;
  credentials?: PersonalCredentials;
}

/**
 * The cooldown keys of the runtimes each run's current step launches, by run key, for the credentials of the run's
 * starter. The starters and the stored credentials of every run are read once. Without a store the keys are `env`.
 */
export async function cooldownKeysOfRuns(
  waiting: readonly RunEntity[],
  { config, runs, credentials }: KeyReaders,
): Promise<Map<string, CooldownKey[]>> {
  const entries = waiting.map((run) => ({
    run,
    runtimes: agentsFor(config.env, run, run.currentStep).map((agent) => agent.runtime),
  }));
  if (!credentials) {
    return new Map(
      entries.map(({ run, runtimes }) => [run.key, runtimes.map((runtime) => ({ runtime, credential: 'env' }))]),
    );
  }
  return cooldownKeysOf(entries, runs, credentials);
}

/** The starters among the runs whose connections are all working, from one read. Nobody is healthy without a store of connections. */
export async function healthyStartersOf(
  waiting: readonly RunEntity[],
  connections?: ConnectionsService,
): Promise<ReadonlySet<string>> {
  const logins = [...new Set(waiting.flatMap((run) => (run.startedBy ? [run.startedBy] : [])))];
  return connections ? connections.healthyAmong(logins) : new Set();
}

/** One read of the pass: its failure is logged and gives `empty`, so the wakes the read does not serve still run. */
export async function readOrLog<T>(logger: Logger, what: string, read: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    logger.warn(`${what} of this pass failed: ${error instanceof Error ? error.message : String(error)}`);
    return empty;
  }
}
