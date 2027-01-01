import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { CommandType } from '../../contract/commands/command';
import type { InterruptionNote } from '../../contract/states/interruption';
import { inOperation } from '../../core/runtime/operation';
import { LiveHub } from '../../live/live.hub';
import { insertAcceptedCommand } from '../commands/accepted-command';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { DocumentRepository } from '../documents/document.repository';
import { AgentCallTextRepository } from '../agent-calls/agent-call-text.repository';
import type { ExchangeLog } from '../agent-calls/agent-call';
import { adoptRow, changedColumns, runOf } from '../runs/run-read';
import { RunOpenItems } from '../runs/run-open-items';
import { addOutcomeChange, lockOutcome } from '../kept-figures/run-outcome';
import { releasedColumns, stampWaitSince } from '../run-state';
import { transaction } from '../database/transaction';
import type { VisitDraft } from './visit';
import { touchBacklog } from '../backlog/rows/change-times';
import { KeptNeedsRepository } from '../stats/kept-needs.repository';
import { isUniqueViolation } from '../database/driver-errors';
import { insertVisit, nextAttempt, tablesOf } from './visit-insert';
import type { StoredVisit } from './visit-insert';
import { StepStatEntity, ResourceSampleEntity, AgentExchangeEntity, DocumentEntity, RunEntity } from '../entities';
import { FINISHED_ROW, finishedSql, WAITING_STATUSES } from '../stats/finished';

export { LIMIT_VISIT } from './visit-insert';

/** The attempt ids a run's flow knows: every stored attempt of any step (reviewers write under the code-review id) and the active one. */
export function knownAttempts(activeAttempt: string | null, stats: readonly { attemptId: string | null }[]): string[] {
  const ids = new Set<string>();
  for (const stat of stats) {
    if (stat.attemptId) {
      ids.add(stat.attemptId);
    }
  }
  if (activeAttempt) {
    ids.add(activeAttempt);
  }
  return [...ids];
}

/** How a finalize ended: the visit it holds, null for a stale attempt, and what it stored when it stored the visit. */
interface Ended {
  stat: StepStatEntity | null;
  stored?: StoredVisit;
}

/** A command that is accepted in the transaction that stores the visit. */
interface FinalizeCommand {
  type: CommandType;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  now: string;
}

@Injectable()
export class VisitRepository {
  private readonly logger = new Logger(VisitRepository.name);

  constructor(
    @InjectRepository(StepStatEntity) private readonly stepStats: Repository<StepStatEntity>,
    @InjectRepository(ResourceSampleEntity) private readonly samples: Repository<ResourceSampleEntity>,
    @InjectRepository(AgentExchangeEntity) private readonly exchanges: Repository<AgentExchangeEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly calls: AgentCallRepository,
    private readonly latestDocuments: DocumentRepository,
    private readonly keptNeeds: KeptNeedsRepository,
    private readonly texts: AgentCallTextRepository,
    private readonly openItems: RunOpenItems,
    @Optional() private readonly live?: LiveHub,
  ) {}

  async finishVisit(run: RunEntity, visit: VisitDraft): Promise<StepStatEntity> {
    return inOperation({ kind: 'visit end', name: 'visit end' }, async () => {
      const { stat, documents } = await transaction(this.dataSource, async (manager) => {
        // A visit of a run that is done or failed moves its active time, which what its outcome counted is worked out from.
        const before = await lockOutcome(manager, run.id);
        const stored = await insertVisit(
          tablesOf(manager),
          this.calls,
          this.latestDocuments,
          this.keptNeeds,
          run,
          visit,
          null,
        );
        if (before) await addOutcomeChange(manager, run.id, before, stored.run);
        return stored;
      });
      this.announce(run, visit, stat, documents);
      return stat;
    });
  }

  /**
   * Tells the live side of the visit, with the id of its row, and of each document it stored, with the id of its row.
   * A kind the visit drafted but stored no row of, and a visit that stored nothing (a stale attempt), name no id.
   */
  private announce(
    run: RunEntity,
    visit: VisitDraft,
    stat: StepStatEntity | null,
    stored: readonly { id: number; kind: string }[],
  ): void {
    const drafts = visit.documents ?? (visit.document ? [visit.document] : []);
    for (const kind of new Set(drafts.map((draft) => draft.kind))) {
      const own = stored.filter((row) => row.kind === kind);
      for (const { id } of own.length > 0 ? own : [{ id: undefined }]) {
        this.live?.changed({ kind: 'document', key: run.key, document: kind, id });
      }
    }
    this.live?.changed({ kind: 'visit', key: run.key, step: visit.step, id: stat?.id });
  }

  /**
   * Stores the visit and moves the run on in one transaction, if `attemptId` is still the run's active attempt.
   * A repeat of an attempt returns its stored visit. A stale attempt stores nothing and returns null.
   * Either way `run` ends up as the row in the database.
   */
  async finalize(
    attemptId: string | null,
    run: RunEntity,
    visit: VisitDraft,
    command?: FinalizeCommand,
  ): Promise<StepStatEntity | null> {
    return inOperation({ kind: 'visit end', name: 'visit end' }, async () => {
      const { stat, stored } = await this.storeEnd(attemptId, run, visit, command);
      if (!stat) {
        this.logger.warn(`stale attempt ${attemptId} of ${run.key}`);
      }
      // Only a visit stored in this call has its run row and its documents from the write; any other wrote nothing.
      adoptRow(run, stored?.run ?? (await this.dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id })));
      this.announce(run, visit, stat, stored?.documents ?? (await this.documentsOf(stat)));
      return stat;
    });
  }

  /** The documents a visit stored earlier, read only when the live side is there to hear of them. */
  private async documentsOf(stat: StepStatEntity | null): Promise<{ id: number; kind: string }[]> {
    if (!stat || !this.live) {
      return [];
    }
    return this.documents.find({
      select: { id: true, kind: true },
      where: { stepStatId: stat.id },
      order: { id: 'ASC' },
    });
  }

  private storeEnd(
    attemptId: string | null,
    run: RunEntity,
    visit: VisitDraft,
    command?: FinalizeCommand,
  ): Promise<Ended> {
    return transaction(this.dataSource, async (manager): Promise<Ended> => {
      const { id } = run;
      stampWaitSince(run, visit.finishedAt);
      const before = await lockOutcome(manager, id);
      const moved = await manager
        .getRepository(RunEntity)
        .createQueryBuilder()
        .update()
        .set({
          ...changedColumns(run),
          ...releasedColumns(),
          stepStartedAt: null,
          updatedAt: visit.finishedAt,
          revision: () => 'revision + 1',
        })
        .where('id = :id AND active_attempt IS NOT DISTINCT FROM :attemptId', { id, attemptId })
        .returning('*')
        .execute();
      const [record] = moved.raw as Record<string, unknown>[];
      // The run did not move: the attempt is a repeat when its visit is stored, and stale when it is not.
      if (!record)
        return {
          stat: attemptId
            ? await manager.getRepository(StepStatEntity).findOneBy({ attemptId, ...FINISHED_ROW })
            : null,
        };
      const written = runOf(manager, record);
      await touchBacklog(manager, run.backlogId, visit.finishedAt);
      if (command) {
        await insertAcceptedCommand(manager, {
          runId: id,
          type: command.type,
          payload: JSON.stringify(command.payload),
          idempotencyKey: command.idempotencyKey,
          now: command.now,
        });
      }
      const stored = await insertVisit(
        tablesOf(manager),
        this.calls,
        this.latestDocuments,
        this.keptNeeds,
        run,
        visit,
        attemptId,
        written,
      );
      // The visit's own write moved the run's active time, so the outcome is worked out from the row it gave back.
      if (before) await addOutcomeChange(manager, id, before, stored.run);
      // The hold writes only the state of the run, and hands back the row it wrote.
      const held = await this.openItems.hold(manager, { id }, stored.run);
      return { stat: stored.stat, stored: held ? { ...stored, run: held } : stored };
    }).catch(async (error: unknown) => {
      if (attemptId && isUniqueViolation(error)) {
        return { stat: await this.stepStats.findOneBy({ attemptId, ...FINISHED_ROW }) };
      }
      throw error;
    });
  }

  /**
   * The relaunch of a cut visit ended before its step took the run: `run`, as the caller changed it, is saved and the
   * interruption note of the visit is replaced, in one transaction, and the live side hears of the note's row. Nothing
   * is written when the run moved since it was read. Either way `run` ends up as the row in the database.
   */
  async endRelaunch(
    run: RunEntity,
    stat: Pick<StepStatEntity, 'id'>,
    note: InterruptionNote,
    at: string,
  ): Promise<boolean> {
    let rewritten: Pick<DocumentEntity, 'id'>[] = [];
    const ended = await transaction(this.dataSource, async (manager) => {
      const { id } = run;
      stampWaitSince(run, at);
      const before = await lockOutcome(manager, id);
      const moved = await manager
        .getRepository(RunEntity)
        .createQueryBuilder()
        .update()
        .set({ ...changedColumns(run), updatedAt: at, revision: () => 'revision + 1' })
        .where('id = :id AND revision = :revision', { id, revision: run.revision })
        .execute();
      if (!moved.affected) return false;
      if (before) await addOutcomeChange(manager, id, before);
      await touchBacklog(manager, run.backlogId, at);
      const where = { stepStatId: stat.id, kind: 'interruption' };
      rewritten = await manager.getRepository(DocumentEntity).find({ select: { id: true }, where });
      await manager.getRepository(DocumentEntity).update(where, { body: JSON.stringify(note) });
      await this.openItems.hold(manager, { id });
      return true;
    });
    adoptRow(run, await this.dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id }));
    if (ended) {
      for (const { id } of rewritten) {
        this.live?.changed({ kind: 'document', key: run.key, document: 'interruption', id });
      }
    }
    return ended;
  }

  async saveStat(stat: StepStatEntity): Promise<void> {
    await this.stepStats.save(stat);
  }

  /** The content each project was checked at by the newest checks visit; null when there is none or it did not pass. */
  async latestChecked(runId: number): Promise<Record<string, string> | null> {
    const stat = await this.stepStats.findOne({
      where: { runId, step: 'checks', ...FINISHED_ROW },
      order: { id: 'DESC' },
    });
    return stat?.checkedCommits ? (JSON.parse(stat.checkedCommits) as Record<string, string>) : null;
  }

  /** The number the next visit of a step gets on the run page. */
  async nextAttempt(runId: number, step: string): Promise<number> {
    return nextAttempt(this.stepStats, runId, step);
  }

  async listStats(runId: number): Promise<StepStatEntity[]> {
    return this.stepStats.find({ where: { runId, ...FINISHED_ROW }, order: { id: 'ASC' } });
  }

  /** The visit rows of each of the runs, oldest first, by run id, in one query. A run with none has an empty list. */
  async statsOfRuns(runIds: readonly number[]): Promise<Map<number, StepStatEntity[]>> {
    const byRun = new Map<number, StepStatEntity[]>(runIds.map((runId) => [runId, []]));
    if (runIds.length === 0) {
      return byRun;
    }
    const found = await this.stepStats.find({ where: { runId: In(runIds), ...FINISHED_ROW }, order: { id: 'ASC' } });
    for (const stat of found) byRun.get(stat.runId)?.push(stat);
    return byRun;
  }

  /** The visit rows of the run with these ids, oldest first. An id of another run is not read. */
  async statsByIds(runId: number, ids: number[]): Promise<StepStatEntity[]> {
    return ids.length === 0
      ? []
      : this.stepStats.find({ where: { runId, id: In(ids), ...FINISHED_ROW }, order: { id: 'ASC' } });
  }

  /** The newest visit row of the run, of any step; null when it has none. */
  async lastStat(runId: number): Promise<StepStatEntity | null> {
    return this.stepStats.findOne({ where: { runId, ...FINISHED_ROW }, order: { id: 'DESC' } });
  }

  /** When each step of each of the runs finished a visit, by run id, in one read whatever the number of runs. */
  async finishesOf(runIds: number[]): Promise<Map<number, Pick<StepStatEntity, 'step' | 'finishedAt'>[]>> {
    const found = runIds.length
      ? await this.stepStats.find({
          where: { runId: In(runIds), ...FINISHED_ROW },
          select: { runId: true, step: true, finishedAt: true },
        })
      : [];
    const byRun = new Map<number, Pick<StepStatEntity, 'step' | 'finishedAt'>[]>();
    for (const { runId, step, finishedAt } of found)
      byRun.set(runId, [...(byRun.get(runId) ?? []), { step, finishedAt }]);
    return byRun;
  }

  /**
   * The latest visit of each of the runs, with only its id, kill reason, attempt and end time, in two reads whatever
   * the number of runs.
   */
  async latestVisits(
    runIds: number[],
  ): Promise<Map<number, Pick<StepStatEntity, 'id' | 'killReason' | 'reasonCode' | 'attemptId' | 'finishedAt'>>> {
    if (runIds.length === 0) {
      return new Map();
    }
    const newest: { id: number }[] = await this.stepStats
      .createQueryBuilder('stat')
      .select('MAX(stat.id)', 'id')
      .where('stat.runId IN (:...runIds)', { runIds })
      .andWhere(finishedSql('stat'))
      .groupBy('stat.runId')
      .getRawMany();
    const found = await this.stepStats.find({
      where: { id: In(newest.map(({ id }) => Number(id))), ...FINISHED_ROW },
      select: { id: true, runId: true, killReason: true, reasonCode: true, attemptId: true, finishedAt: true },
    });
    return new Map(found.map((stat) => [stat.runId, stat]));
  }

  /** Whether an agent ran in a finished (done or waiting, returned included) visit of this step: a visit with a stored exchange. */
  async hasAgentVisit(runId: number, step: string): Promise<boolean> {
    const stats = await this.stepStats.find({
      where: { runId, step, status: In(['done', ...WAITING_STATUSES]), ...FINISHED_ROW },
    });
    return this.hasExchange(stats);
  }

  /** Like `hasAgentVisit`, for the visits the step made itself: a start from outside the step (a planner's turn) does not count. */
  async hasStepVisit(runId: number, step: string): Promise<boolean> {
    const stats = await this.stepStats
      .createQueryBuilder('stat')
      .where('stat.runId = :runId AND stat.step = :step AND stat.status IN (:...status)', {
        runId,
        step,
        status: ['done', ...WAITING_STATUSES],
      })
      .andWhere(finishedSql('stat'))
      .andWhere('stat.id NOT IN (SELECT stat_id FROM visit_starts WHERE outside = 1 AND stat_id IS NOT NULL)')
      .getMany();
    return this.hasExchange(stats);
  }

  private async hasExchange(stats: { id: number }[]): Promise<boolean> {
    if (stats.length === 0) {
      return false;
    }
    return (await this.exchanges.count({ where: { stepStatId: In(stats.map((stat) => stat.id)) } })) > 0;
  }

  async listSamples(statIds: number[]): Promise<ResourceSampleEntity[]> {
    if (statIds.length === 0) {
      return [];
    }
    return this.samples.find({ where: { stepStatId: In(statIds) }, order: { id: 'ASC' } });
  }

  async listExchanges(statIds: number[]): Promise<AgentExchangeEntity[]> {
    if (statIds.length === 0) {
      return [];
    }
    return this.exchanges.find({ where: { stepStatId: In(statIds) }, order: { id: 'ASC' } });
  }

  /** The rows of these visits' calls, in order, and which of them have texts. The texts themselves are read one call at a time. */
  async exchangeLog(statIds: number[]): Promise<ExchangeLog> {
    const rows = await this.listExchanges(statIds);
    return { rows, withText: await this.texts.withText(rows.map((row) => row.id)) };
  }
}
