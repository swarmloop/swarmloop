import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, ILike, In, LessThan, Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { LiveHub } from '../../live/live.hub';
import { RunEntity, DocumentEntity } from '../entities';
import type { GateStamp } from '../visits/gate-stamp';
import { latestDocumentsOf, latestNonEmptyOfKind } from './latest-document';
import { OpenItemRules } from '../runs/open-item-rules';
import { RunOpenItems } from '../runs/run-open-items';
import { transaction } from '../database/transaction';

@Injectable()
export class DocumentRepository {
  constructor(
    private readonly clock: Clock,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly openItems: RunOpenItems,
    private readonly rules: OpenItemRules,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /**
   * Stores a document; `by` is who wrote it, kept in the document's author field, none for a document with no author.
   * `within` runs in the transaction that saves the row, after the save, so what it writes stands or falls with the
   * document. It does not run when the body is the latest one, as nothing is written then.
   */
  async putDocument(
    run: RunEntity,
    kind: string,
    body: string,
    by = '',
    within?: (manager: EntityManager) => Promise<void>,
  ): Promise<void> {
    const latest = await this.documents.findOne({
      where: { runId: run.id, kind },
      order: { id: 'DESC' },
    });
    if (latest?.body === body) {
      return;
    }
    const row = this.documents.create({
      runId: run.id,
      stepStatId: 0,
      kind,
      attempt: 0,
      body,
      path: '',
      author: by || null,
      stamp: null,
      createdAt: this.clock.iso(),
    });
    if (within || this.rules.kinds.includes(kind)) {
      await transaction(this.dataSource, async (manager) => {
        await manager.getRepository(DocumentEntity).save(row);
        if (this.rules.kinds.includes(kind)) await this.openItems.hold(manager, { id: run.id });
        await within?.(manager);
      });
    } else {
      await this.documents.save(row);
    }
    this.live?.changed({ kind: 'document', key: run.key, document: kind, id: row.id });
  }

  /** The id of the run with this key, read without the run's row. Null when there is none. */
  private async runIdOf(key: string): Promise<number | null> {
    const found = await this.runs.findOne({ select: { id: true }, where: { key } });
    return found?.id ?? null;
  }

  /** Stamps the latest document of `kind` as a gate for a generation and the files it judged. */
  async stampLatest(run: RunEntity, kind: string, stamp: GateStamp): Promise<void> {
    const latest = await this.documents.findOne({ where: { runId: run.id, kind }, order: { id: 'DESC' } });
    if (latest) {
      await this.documents.update({ id: latest.id }, { stamp: JSON.stringify(stamp) });
    }
  }

  /** The stamp of the latest document of `kind`. Null when there is none or it has no stamp. */
  async latestStamp(key: string, kind: string): Promise<GateStamp | null> {
    const runId = await this.runIdOf(key);
    const latest =
      runId === null ? null : await this.documents.findOne({ where: { runId, kind }, order: { id: 'DESC' } });
    return latest?.stamp ? (JSON.parse(latest.stamp) as GateStamp) : null;
  }

  async latestBody(key: string, kind: string): Promise<string | null> {
    return (await this.latestDocument(key, kind))?.body ?? null;
  }

  async latestDocument(key: string, kind: string): Promise<{ id: number; body: string; createdAt: string } | null> {
    const runId = await this.runIdOf(key);
    if (runId === null) {
      return null;
    }
    const found = await this.documents.findOne({
      where: { runId, kind },
      order: { id: 'DESC' },
    });
    return found ? { id: found.id, body: found.body, createdAt: found.createdAt } : null;
  }

  /** The body of the latest document of `kind` that was stored before the document `beforeId`. Null when there is none. */
  async bodyBefore(key: string, kind: string, beforeId: number): Promise<string | null> {
    const runId = await this.runIdOf(key);
    if (runId === null) {
      return null;
    }
    const found = await this.documents.findOne({
      where: { runId, kind, id: LessThan(beforeId) },
      order: { id: 'DESC' },
    });
    return found?.body ?? null;
  }

  /** The id of the latest document of each kind that the run has. */
  async latestIds(runId: number, kinds: string[]): Promise<Map<string, number>> {
    if (kinds.length === 0) {
      return new Map();
    }
    const found: { kind: string; id: number }[] = await this.documents
      .createQueryBuilder('document')
      .select('document.kind', 'kind')
      .addSelect('MAX(document.id)', 'id')
      .where('document.runId = :runId AND document.kind IN (:...kinds)', { runId, kinds })
      .groupBy('document.kind')
      .getRawMany();
    return new Map(found.map(({ kind, id }) => [kind, Number(id)]));
  }

  /** The latest document of each of `kinds` for each of the runs, in two reads whatever the number of runs. */
  async latestDocuments(runIds: number[], kinds: string[]): Promise<DocumentEntity[]> {
    return latestDocumentsOf(this.documents, runIds, kinds);
  }

  /** The latest document of `kind` of each run whose body is not blank. */
  async latestNonEmptyOfKind(kind: string): Promise<DocumentEntity[]> {
    return latestNonEmptyOfKind(this.documents, kind);
  }

  async hasDocument(key: string, kind: string): Promise<boolean> {
    const runId = await this.runIdOf(key);
    if (runId === null) {
      return false;
    }
    const found = await this.documents.findOne({ where: { runId, kind } });
    return found !== null;
  }

  /** The bodies of every document of `kind` the run has, oldest first. */
  async bodiesOfKind(runId: number, kind: string): Promise<string[]> {
    const found = await this.documents.find({ select: { body: true }, where: { runId, kind }, order: { id: 'ASC' } });
    return found.map((item) => item.body);
  }

  /** The body of each document of `kind` on the given visits of the run, oldest first, with the visit it belongs to. */
  async bodiesOfVisits(
    runId: number,
    kind: string,
    statIds: number[],
  ): Promise<{ stepStatId: number; body: string }[]> {
    if (statIds.length === 0) {
      return [];
    }
    const found = await this.documents.find({
      select: { stepStatId: true, body: true },
      where: { runId, kind, stepStatId: In(statIds) },
      order: { id: 'ASC' },
    });
    return found.map(({ stepStatId, body }) => ({ stepStatId, body }));
  }

  /** The time the latest document of `kind` was written. Null when the run has none. */
  async latestCreatedAt(key: string, kind: string): Promise<string | null> {
    const runId = await this.runIdOf(key);
    const latest = runId !== null && (await this.documents.findOne({ where: { runId, kind }, order: { id: 'DESC' } }));
    return latest ? latest.createdAt : null;
  }

  /** The body and the time of every document of `kind` the run has, oldest first. */
  async revisionsOfKind(runId: number, kind: string): Promise<{ body: string; createdAt: string }[]> {
    const found = await this.documents.find({
      select: { body: true, createdAt: true },
      where: { runId, kind },
      order: { id: 'ASC' },
    });
    return found.map(({ body, createdAt }) => ({ body, createdAt }));
  }

  /** Every document of the run whose kind is one of `kinds` or starts with one of `prefixes`, oldest first. */
  async documentsOfKinds(runId: number, kinds: string[], prefixes: string[] = []): Promise<DocumentEntity[]> {
    const where = [
      ...(kinds.length > 0 ? [{ runId, kind: In(kinds) }] : []),
      ...prefixes.map((prefix) => ({ runId, kind: ILike(`${prefix}%`) })),
    ];
    return where.length === 0 ? [] : this.documents.find({ where, order: { id: 'ASC' } });
  }

  /** The documents of the run with these ids, oldest first. An id of another run is not read. */
  async documentsByIds(runId: number, ids: number[]): Promise<DocumentEntity[]> {
    return ids.length === 0 ? [] : this.documents.find({ where: { runId, id: In(ids) }, order: { id: 'ASC' } });
  }

  /** The documents of the run whose kind starts with `prefix`, a fixed text with no wildcard, oldest first. */
  async ofKindPrefix(runId: number, prefix: string): Promise<DocumentEntity[]> {
    return this.documents.find({ where: { runId, kind: ILike(`${prefix}%`) }, order: { id: 'ASC' } });
  }

  async listDocuments(runId: number): Promise<DocumentEntity[]> {
    return this.documents.find({ where: { runId }, order: { id: 'ASC' } });
  }
}
