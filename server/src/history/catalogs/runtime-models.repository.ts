import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { RuntimeModelEntity } from './tables';

interface ModelTry {
  /** JSON text of model to price row; absent keeps the stored prices. */
  prices?: string;
  /** JSON text of model to context tokens; absent keeps the stored map. */
  contexts?: string;
  /** The model list output; absent keeps the stored list. */
  modelList?: string;
  failure: string | null;
}

@Injectable()
export class RuntimeModelsRepository {
  constructor(@InjectRepository(RuntimeModelEntity) private readonly rows: Repository<RuntimeModelEntity>) {}

  async find(runtime: string): Promise<RuntimeModelEntity | null> {
    return this.rows.findOne({ where: { runtime } });
  }

  /** The rows of these runtimes in one read; a runtime with no row is absent, and no runtimes read nothing. */
  async findMany(runtimes: readonly string[]): Promise<RuntimeModelEntity[]> {
    return runtimes.length === 0 ? [] : this.rows.find({ where: { runtime: In([...runtimes]) } });
  }

  async all(): Promise<RuntimeModelEntity[]> {
    return this.rows.find({ order: { runtime: 'ASC' } });
  }

  /** Stores each piece it is given and keeps the other; the try and its failure are always stored, the refresh only when the try was clean. */
  async saveTry(runtime: string, found: ModelTry, at: string): Promise<void> {
    const row = await this.rowOf(runtime);
    if (found.prices !== undefined) row.prices = found.prices;
    if (found.contexts !== undefined) row.contexts = found.contexts;
    if (found.modelList !== undefined) row.modelList = found.modelList;
    row.triedAt = at;
    row.failure = found.failure;
    if (found.failure === null) row.refreshedAt = at;
    await this.rows.save(row);
  }

  /** Stores a model list read outside a refresh; the time of the last try and the failure stay. */
  async saveModelList(runtime: string, output: string, at: string): Promise<void> {
    const row = await this.rowOf(runtime);
    row.modelList = output;
    row.refreshedAt = at;
    await this.rows.save(row);
  }

  private async rowOf(runtime: string): Promise<RuntimeModelEntity> {
    return (
      (await this.find(runtime)) ??
      this.rows.create({
        runtime,
        prices: '{}',
        contexts: '{}',
        modelList: '',
        refreshedAt: null,
        triedAt: null,
        failure: null,
      })
    );
  }
}
