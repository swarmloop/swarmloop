import { Injectable } from '@nestjs/common';
import { Clock } from '../../core/clock';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import type { RuntimeModelEntity } from '../../history/catalogs/tables';
import { runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { findModelEntry, type ModelPrice } from '../limits/limits';
import { withDeclaredCacheRates } from './declared-cache-rates';

/** The prices a stored row holds for a runtime, with the cache rates the runtime declares; none without a row. */
function priceTable(row: Pick<RuntimeModelEntity, 'prices'> | null, runtime: RuntimeName): Record<string, ModelPrice> {
  const stored = row ? (JSON.parse(row.prices) as Record<string, ModelPrice>) : {};
  return withDeclaredCacheRates(stored, runtime);
}

/** The prices and model lists the server stored. It reads the table only and never the network. */
@Injectable()
export class StoredModels {
  constructor(
    private readonly rows: RuntimeModelsRepository,
    private readonly clock: Clock,
  ) {}

  async prices(runtime: RuntimeName): Promise<Record<string, ModelPrice>> {
    return priceTable(await this.rows.find(runtime), runtime);
  }

  /** The prices of each of the runtimes, read in one statement. */
  async pricesOf(runtimes: readonly RuntimeName[]): Promise<Map<RuntimeName, Record<string, ModelPrice>>> {
    const rows = new Map((await this.rows.findMany(runtimes)).map((row) => [row.runtime, row]));
    return new Map(runtimes.map((runtime) => [runtime, priceTable(rows.get(runtime) ?? null, runtime)]));
  }

  /** The context window in tokens of a model, matched as its price is, or null when the stored map does not name it. */
  async contextTokens(runtime: RuntimeName, model: string): Promise<number | null> {
    const row = await this.rows.find(runtime);
    const stored = row ? (JSON.parse(row.contexts) as Record<string, number>) : {};
    return findModelEntry(model, stored);
  }

  /** The raw output of the runtime's model list, or an empty text when none is stored. */
  async modelList(runtime: RuntimeName): Promise<string> {
    return (await this.rows.find(runtime))?.modelList ?? '';
  }

  /** Stores a list read outside a refresh and gives it to the runtime. */
  async saveModelList(runtime: RuntimeName, output: string): Promise<void> {
    await this.rows.saveModelList(runtime, output, this.clock.iso());
    runtimeFor(runtime).useModelList(output);
  }
}
