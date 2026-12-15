import { Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { parseSubtasks, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { LiveHub } from '../../../live/live.hub';
import { DocumentRepository } from '../../documents/document.repository';
import { RunEntity } from '../run.entity';

/**
 * The task order of each epic's latest `subtasks` document, kept per epic run id. An epic's order is read once and
 * dropped only when the hub reports a `subtasks` document change for that run, so a step change of a subtask reads no
 * document.
 */
@Injectable()
export class SubtaskOrders implements OnModuleDestroy {
  private readonly logger = new Logger(SubtaskOrders.name);
  private readonly orders = new Map<number, string[]>();
  private readonly generations = new Map<number, number>();
  private pending: Promise<void> = Promise.resolve();
  private stop: (() => void) | null = null;

  constructor(
    private readonly documents: DocumentRepository,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @Optional() live?: LiveHub,
  ) {
    this.stop =
      live?.onChanged((change) => {
        if (change.kind === 'document' && change.document === SUBTASKS_KIND) {
          this.pending = this.pending.then(() => this.drop(change.key)).catch((error: unknown) => this.forgetAll(error));
        }
      }) ?? null;
  }

  /** The task ids in order for each of the epics; an epic with no document has an empty order. */
  async orderOf(epicIds: readonly number[]): Promise<Map<number, string[]>> {
    await this.pending;
    const missing = epicIds.filter((id) => !this.orders.has(id));
    if (missing.length > 0) {
      const seen = new Map(missing.map((id) => [id, this.generations.get(id) ?? 0]));
      const documents = await this.documents.latestDocuments(missing, [SUBTASKS_KIND]);
      const read = new Map(documents.map((document) => [document.runId, parseSubtasks(document.body).map((task) => task.id)]));
      for (const id of missing) {
        if ((this.generations.get(id) ?? 0) === seen.get(id)) {
          this.orders.set(id, read.get(id) ?? []);
        }
      }
      return new Map(epicIds.map((id) => [id, this.orders.get(id) ?? read.get(id) ?? []]));
    }
    return new Map(epicIds.map((id) => [id, this.orders.get(id) ?? []]));
  }

  async onModuleDestroy(): Promise<void> {
    this.stop?.();
    this.stop = null;
    await this.pending;
  }

  /** A drop that failed leaves no order trusted: every epic is read again. */
  private forgetAll(error: unknown): void {
    this.logger.warn(`Subtask orders dropped: ${error instanceof Error ? error.message : String(error)}`);
    this.orders.clear();
  }

  private async drop(key: string): Promise<void> {
    const run = await this.runs.findOne({ select: { id: true }, where: { key } });
    if (!run) return;
    this.generations.set(run.id, (this.generations.get(run.id) ?? 0) + 1);
    this.orders.delete(run.id);
  }
}
