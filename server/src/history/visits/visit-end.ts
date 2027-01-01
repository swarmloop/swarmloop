import type { DataSource, Repository } from 'typeorm';
import type { CommandType } from '../../contract/commands/command';
import { insertAcceptedCommand } from '../commands/accepted-command';
import type { AgentCallRepository } from '../agent-calls/agent-call.repository';
import type { DocumentRepository } from '../documents/document.repository';
import type { KeptNeedsRepository } from '../stats/kept-needs.repository';
import type { RunOpenItems } from '../runs/run-open-items';
import { changedColumns, runOf } from '../runs/run-read';
import { releasedColumns, stampWaitSince } from '../run-state';
import { addOutcomeChange, lockOutcome } from '../kept-figures/run-outcome';
import { transaction } from '../database/transaction';
import { touchBacklog } from '../backlog/rows/change-times';
import { isUniqueViolation } from '../database/driver-errors';
import { FINISHED_ROW } from '../stats/finished';
import { followRun } from '../step-status';
import { insertVisit, tablesOf } from './visit-insert';
import type { StoredVisit } from './visit-insert';
import type { VisitDraft } from './visit';
import { StepStatEntity, RunEntity } from '../entities';

/**
 * How a finalize ended: the visit it holds, null for a stale attempt, what it stored when it stored the visit, and the
 * steps whose status row the end changed, which the caller tells once the transaction has committed.
 */
export interface Ended {
  stat: StepStatEntity | null;
  stored?: StoredVisit;
  changed?: string[];
}

/** A command that is accepted in the transaction that stores the visit. */
export interface FinalizeCommand {
  type: CommandType;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  now: string;
}

/** The tables and services a visit end writes with, as the visit repository holds them. */
export interface VisitEndDeps {
  dataSource: DataSource;
  stepStats: Repository<StepStatEntity>;
  calls: AgentCallRepository;
  latestDocuments: DocumentRepository;
  keptNeeds: KeptNeedsRepository;
  openItems: RunOpenItems;
}

/**
 * Stores the visit and moves the run on in one transaction, if `attemptId` is still the run's active attempt.
 * A repeat of an attempt returns its stored visit. A stale attempt stores nothing and returns null.
 * Either way `run` ends up as the row in the database.
 */
export function storeVisitEnd(
  deps: VisitEndDeps,
  attemptId: string | null,
  run: RunEntity,
  visit: VisitDraft,
  command?: FinalizeCommand,
): Promise<Ended> {
  return transaction(deps.dataSource, async (manager): Promise<Ended> => {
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
        stat: attemptId ? await manager.getRepository(StepStatEntity).findOneBy({ attemptId, ...FINISHED_ROW }) : null,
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
      deps.calls,
      deps.latestDocuments,
      deps.keptNeeds,
      run,
      visit,
      attemptId,
      written,
    );
    // The visit's own write moved the run's active time, so the outcome is worked out from the row it gave back.
    if (before) await addOutcomeChange(manager, id, before, stored.run);
    // The hold writes only the state of the run, and hands back the row it wrote.
    const held = await deps.openItems.hold(manager, { id }, stored.run);
    // The status of the run's current step follows the write: the visit's own row is already stored above.
    const changed = await followRun(manager, before, held ?? stored.run, stored.stat);
    return { stat: stored.stat, stored: held ? { ...stored, run: held } : stored, changed };
  }).catch(async (error: unknown) => {
    if (attemptId && isUniqueViolation(error)) {
      return { stat: await deps.stepStats.findOneBy({ attemptId, ...FINISHED_ROW }) };
    }
    throw error;
  });
}
