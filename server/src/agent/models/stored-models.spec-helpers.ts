import type { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import type { RuntimeModelEntity } from '../../history/catalogs/tables';
import type { Clock } from '../../core/clock';
import type { ModelPrice } from '../limits/limits';
import { StoredModels } from './stored-models';

/** A StoredModels over rows kept in memory, for specs that need the table's behavior without a database. */
export function memoryStoredModels(clock: Clock) {
  const rows = new Map<string, RuntimeModelEntity>();
  const repository = {
    find: (runtime: string) => Promise.resolve(rows.get(runtime) ?? null),
    saveModelList: (runtime: string, output: string, at: string) => {
      const row = rows.get(runtime) ?? {
        runtime,
        prices: '{}',
        contexts: '{}',
        modelList: '',
        refreshedAt: null,
        triedAt: null,
        failure: null,
      };
      rows.set(runtime, { ...row, modelList: output, refreshedAt: at });
      return Promise.resolve();
    },
  } as unknown as RuntimeModelsRepository;
  return { stored: new StoredModels(repository, clock), rows };
}

/** Puts a runtime's price table into the rows of a `memoryStoredModels`, as a refresh stores it. */
export function seedPrices(
  rows: Map<string, RuntimeModelEntity>,
  runtime: string,
  prices: Record<string, ModelPrice>,
): void {
  const row = rows.get(runtime);
  rows.set(runtime, {
    runtime,
    contexts: '{}',
    modelList: '',
    refreshedAt: null,
    triedAt: null,
    failure: null,
    ...row,
    prices: JSON.stringify(prices),
  });
}

/** Puts a runtime's context windows into the rows of a `memoryStoredModels`, as a refresh stores them. */
export function seedContexts(
  rows: Map<string, RuntimeModelEntity>,
  runtime: string,
  contexts: Record<string, number>,
): void {
  const row = rows.get(runtime);
  rows.set(runtime, {
    runtime,
    prices: '{}',
    modelList: '',
    refreshedAt: null,
    triedAt: null,
    failure: null,
    ...row,
    contexts: JSON.stringify(contexts),
  });
}

/** A `memoryStoredModels` whose cursor, claude and codex rows hold the price row `m`, as a refresh stores it. */
export function pricedModels(clock: Clock) {
  const made = memoryStoredModels(clock);
  for (const runtime of ['cursor', 'claude', 'codex']) {
    seedPrices(made.rows, runtime, {
      m: {
        inputPerMillion: 1,
        outputPerMillion: 1,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
        cacheWrite5mPerMillion: null,
        cacheWrite1hPerMillion: null,
      },
    });
  }
  return made;
}
