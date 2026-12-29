import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, ILike, In, Repository } from 'typeorm';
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
   * With a `file` (the id of the command that wrote it, kept in the row's path) the document is the latest one when
   * the latest row of its kind has that path, whatever its body: a repeated command writes nothing, and a new command
   * writes its row even when the body is the same.
   */
  async putDocument(
    run: RunEntity,
    kind: string,
    body: string,
    by = '',
    within?: (manager: EntityManager) => Promise<void>,
    file = '',
  ): Promise<void> {
    const latest = await this.documents.findOne({
      where: { runId: run.id, kind },
      order: { id: 'DESC' },
    });
    if (file ? latest?.path === file : latest?.body === body) {
      return;
    }
    const row = this.newRow(run, kind, body, by, file);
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

  private newRow(run: RunEntity, kind: string, body: string, by: string, file = ''): DocumentEntity {
    return this.documents.create({
      runId: run.id,
      stepStatId: 0,
      kind,
      attempt: 0,
      body,
      path: file,
      author: by || null,
      stamp: null,
      createdAt: this.clock.iso(),
    });
  }

  /**
   * Stores the next document of `kind` as `change` makes it from the latest body ('' when there is none). The read and the
   * insert are one transaction, and transactions of a connection run one at a time, so two appends at the same moment both
   * stay. Nothing is written when the body does not change.
   */
  async appendLatest(run: RunEntity, kind: string, change: (latest: string) => string): Promise<void> {
    const row = await transaction(this.dataSource, async (manager) => {
      const stored = (await this.latestBodiesOf(run.key, [kind], manager)).get(kind);
      const body = change(stored ?? '');
      if (body === stored) return null;
      const saved = await manager.getRepository(DocumentEntity).save(this.newRow(run, kind, body, ''));
      if (this.rules.kinds.includes(kind)) await this.openItems.hold(manager, { id: run.id });
      return saved;
    });
    if (row) this.live?.changed({ kind: 'document', key: run.key, document: kind, id: row.id });
  }

  /** The documents of `kind` of the run with this key: one query that joins the run, so a key is not read for its id first. */
  private ofKindOfKey(key: string, kind: string) {
    return this.documents
      .createQueryBuilder('document')
      .innerJoin(RunEntity, 'run', 'run.id = document.runId')
      .where('run.key = :key AND document.kind = :kind', { key, kind });
  }

  /** The latest document of `kind` of the run with this key, or of those before `beforeId`. Null when there is none. */
  private async latestOf(key: string, kind: string, beforeId?: number): Promise<DocumentEntity | null> {
    const query = this.ofKindOfKey(key, kind);
    if (beforeId !== undefined) {
      query.andWhere('document.id < :beforeId', { beforeId });
    }
    return query.orderBy('document.id', 'DESC').limit(1).getOne();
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
    const latest = await this.latestOf(key, kind);
    return latest?.stamp ? (JSON.parse(latest.stamp) as GateStamp) : null;
  }

  async latestBody(key: string, kind: string): Promise<string | null> {
    return (await this.latestDocument(key, kind))?.body ?? null;
  }

  async latestDocument(key: string, kind: string): Promise<{ id: number; body: string; createdAt: string } | null> {
    const found = await this.latestOf(key, kind);
    return found ? { id: found.id, body: found.body, createdAt: found.createdAt } : null;
  }

  /** The body of the latest document of `kind` that was stored before the document `beforeId`. Null when there is none. */
  async bodyBefore(key: string, kind: string, beforeId: number): Promise<string | null> {
    return (await this.latestOf(key, kind, beforeId))?.body ?? null;
  }

  /**
   * The body of the latest document of each of `kinds` of the run with this key, by kind, in one query. A kind with none
   * has no entry. With a `manager` the query runs in its transaction and sees what the transaction wrote.
   */
  async latestBodiesOf(key: string, kinds: readonly string[], manager?: EntityManager): Promise<Map<string, string>> {
    if (kinds.length === 0) {
      return new Map();
    }
    const found: { kind: string; body: string }[] = await (manager?.getRepository(DocumentEntity) ?? this.documents)
      .createQueryBuilder('document')
      .innerJoin(RunEntity, 'run', 'run.id = document.runId')
      .distinctOn(['document.kind'])
      .select('document.kind', 'kind')
      .addSelect('document.body', 'body')
      .where('run.key = :key AND document.kind IN (:...kinds)', { key, kinds })
      .orderBy('document.kind')
      .addOrderBy('document.id', 'DESC')
      .getRawMany();
    return new Map(found.map(({ kind, body }) => [kind, body]));
  }

  /** The body of the latest document of `kind` of each of the runs with these keys, by key, in one query. A run with none has no entry. */
  async latestBodyOfRuns(keys: readonly string[], kind: string): Promise<Map<string, string>> {
    if (keys.length === 0) {
      return new Map();
    }
    const found: { key: string; body: string }[] = await this.documents
      .createQueryBuilder('document')
      .innerJoin(RunEntity, 'run', 'run.id = document.runId')
      .distinctOn(['run.key'])
      .select('run.key', 'key')
      .addSelect('document.body', 'body')
      .where('run.key IN (:...keys) AND document.kind = :kind', { keys, kind })
      .orderBy('run.key')
      .addOrderBy('document.id', 'DESC')
      .getRawMany();
    return new Map(found.map(({ key, body }) => [key, body]));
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

  /** The latest document of each of `kinds` for each of the runs, in one statement whatever the number of runs. */
  async latestDocuments(runIds: readonly number[], kinds: readonly string[]): Promise<DocumentEntity[]> {
    return latestDocumentsOf(this.documents, runIds, kinds);
  }

  /** The latest document of `kind` of each run whose body is not blank. */
  async latestNonEmptyOfKind(kind: string): Promise<DocumentEntity[]> {
    return latestNonEmptyOfKind(this.documents, kind);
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
    return (await this.latestOf(key, kind))?.createdAt ?? null;
  }

  /** `revisionsOfKind` for each of the runs, by run id, in one query. A run with none has an empty list. */
  async revisionsOfKindOf(
    runIds: readonly number[],
    kind: string,
  ): Promise<Map<number, { body: string; createdAt: string }[]>> {
    const byRun = new Map<number, { body: string; createdAt: string }[]>(runIds.map((runId) => [runId, []]));
    if (runIds.length === 0) {
      return byRun;
    }
    const found = await this.documents.find({
      select: { runId: true, body: true, createdAt: true },
      where: { runId: In([...runIds]), kind },
      order: { id: 'ASC' },
    });
    for (const { runId, body, createdAt } of found) {
      byRun.get(runId)?.push({ body, createdAt });
    }
    return byRun;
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

  /** The documents of these runs whose kind starts with `prefix`, a fixed text with no wildcard, oldest first, by run id; a run with none is absent. */
  async ofKindPrefix(runIds: readonly number[], prefix: string): Promise<Map<number, DocumentEntity[]>> {
    const found = new Map<number, DocumentEntity[]>();
    if (runIds.length === 0) return found;
    const rows = await this.documents.find({
      where: { runId: In([...runIds]), kind: ILike(`${prefix}%`) },
      order: { id: 'ASC' },
    });
    for (const row of rows) found.set(row.runId, [...(found.get(row.runId) ?? []), row]);
    return found;
  }

  async listDocuments(runId: number): Promise<DocumentEntity[]> {
    return this.documents.find({ where: { runId }, order: { id: 'ASC' } });
  }
}
