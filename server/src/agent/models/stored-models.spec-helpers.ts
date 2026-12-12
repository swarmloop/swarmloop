import type { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import type { RuntimeModelEntity } from '../../history/catalogs/tables';
import type { Clock } from '../../core/clock';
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
