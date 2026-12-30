import type { EntityManager } from 'typeorm';
import { In, IsNull, MoreThanOrEqual, Not } from 'typeorm';
import { rows } from '../../database/raw-query';
import { DecisionEntity } from '../backlog.entities';
import { saveRow } from './save-row';

export type DecisionSaidBy = 'person' | 'planner';

export interface DecisionRecord {
  id?: number;
  backlogId: number;
  text: string;
  who: string;
  createdAt: string;
  /** The milestone whose acceptance ends the line; null when it holds until it is replaced. */
  milestone?: number | null;
  /** Who said it; null for an old line, which has no speaker. */
  saidBy?: DecisionSaidBy | null;
  endedAt?: string | null;
  endReason?: string | null;
}

/** The open lines an end takes: these ids, the holding lines of a milestone, or the old lines up to this id. */
export type DecisionSelection = { ids: number[] } | { milestone: number } | { oldUpTo: number };

/** The decision reads and writes of a backlog, the same ones alone or inside one transaction. */
export interface DecisionWriters {
  addDecision(record: DecisionRecord): Promise<DecisionRecord>;
  /** The lines that hold: not ended, with a speaker, oldest first. */
  decisions(backlogId: number): Promise<DecisionRecord[]>;
  /** The lines with these ids, ended ones included, oldest first, by primary key. */
  decisionsByIds(backlogId: number, ids: number[]): Promise<DecisionRecord[]>;
  /** The old lines still open: how many, and the newest id of them (null when none). */
  oldDecisionCount(backlogId: number): Promise<{ count: number; last: number | null }>;
  /** The old lines still open, oldest first. */
  oldDecisions(backlogId: number): Promise<DecisionRecord[]>;
  /** Ends the open lines `which` selects with this time and reason, and gives the lines it ended, oldest first. */
  endDecisions(backlogId: number, which: DecisionSelection, reason: string, at: string): Promise<DecisionRecord[]>;
}

/** The decision reads and writes of a backlog on one manager: the one place a decision is stored and read. */
export function decisionWritersOn(manager: EntityManager): DecisionWriters {
  return {
    async addDecision(record) {
      return saveRow(manager, DecisionEntity, {
        milestone: null,
        endedAt: null,
        endReason: null,
        ...record,
        saidBy: record.saidBy === undefined ? 'planner' : record.saidBy,
        id: record.id as number,
      });
    },
    decisions: (backlogId) => decisions(manager, backlogId),
    decisionsByIds: (backlogId, ids) => decisionsByIds(manager, backlogId, ids),
    oldDecisionCount: (backlogId) => oldDecisionCount(manager, backlogId),
    oldDecisions: (backlogId) => oldDecisions(manager, backlogId),
    endDecisions: (backlogId, which, reason, at) => endDecisions(manager, backlogId, which, reason, at),
  };
}

/** The condition of a line that holds: not ended and with a speaker. Matches the holding index. */
const holding = () => ({ endedAt: IsNull(), saidBy: Not(IsNull()) });

/** The condition of an old line still open: not ended and with no speaker. Matches the old-line index. */
const old = () => ({ endedAt: IsNull(), saidBy: IsNull() });

/** The lines that hold of a backlog, oldest first, by the holding index. */
export async function decisions(manager: EntityManager, backlogId: number): Promise<DecisionRecord[]> {
  return manager.find(DecisionEntity, { where: { backlogId, ...holding() }, order: { id: 'ASC' } });
}

/** The lines that hold of a backlog from the one with this id on, oldest first, by the holding index. */
export async function decisionTail(
  manager: EntityManager,
  backlogId: number,
  firstDecisionId: number,
): Promise<DecisionRecord[]> {
  return manager.find(DecisionEntity, {
    where: { backlogId, id: MoreThanOrEqual(firstDecisionId), ...holding() },
    order: { id: 'ASC' },
  });
}

/** The id of the newest decision of a backlog, of any line; null when it has none. One read by the index on the backlog and the id. */
export async function lastDecisionId(manager: EntityManager, backlogId: number): Promise<number | null> {
  const newest = await manager.findOne(DecisionEntity, {
    select: { id: true },
    where: { backlogId },
    order: { id: 'DESC' },
  });
  return newest?.id ?? null;
}

/** The lines with these ids, ended ones included, oldest first; none is read for an empty list. */
export async function decisionsByIds(
  manager: EntityManager,
  backlogId: number,
  ids: number[],
): Promise<DecisionRecord[]> {
  if (ids.length === 0) return [];
  return manager.find(DecisionEntity, { where: { backlogId, id: In(ids) }, order: { id: 'ASC' } });
}

/** How many old lines of a backlog are still open, and the newest of them, by the old-line index in one statement. */
export async function oldDecisionCount(
  manager: EntityManager,
  backlogId: number,
): Promise<{ count: number; last: number | null }> {
  const [found] = await rows<{ count: string; last: number | null }>(
    manager,
    `SELECT COUNT(*) AS "count", MAX(id) AS "last" FROM backlog_decisions
       WHERE backlog_id = :backlogId AND ended_at IS NULL AND said_by IS NULL`,
    { backlogId },
  );
  return { count: Number(found.count), last: found.last === null ? null : Number(found.last) };
}

/** The old lines of a backlog that are still open, oldest first, by the old-line index. */
export async function oldDecisions(manager: EntityManager, backlogId: number): Promise<DecisionRecord[]> {
  return manager.find(DecisionEntity, { where: { backlogId, ...old() }, order: { id: 'ASC' } });
}

/** The columns of a decision as the entity names them, for a statement that returns rows. */
const DECISION_COLUMNS = `id, backlog_id AS "backlogId", text, who, created_at AS "createdAt", milestone,
  said_by AS "saidBy", ended_at AS "endedAt", end_reason AS "endReason"`;

/** The condition that picks the open lines an end takes, and its named values. */
function selectionOf(which: DecisionSelection): [string, Record<string, unknown>] {
  if ('ids' in which) return ['id IN (:...ids)', { ids: which.ids }];
  if ('milestone' in which) return ['said_by IS NOT NULL AND milestone = :milestone', { milestone: which.milestone }];
  return ['said_by IS NULL AND id <= :oldUpTo', { oldUpTo: which.oldUpTo }];
}

/**
 * Ends the open lines that `which` selects in one UPDATE, and gives them back oldest first. Nothing is deleted: an ended
 * line keeps its text, its speaker and its milestone, with the time and the reason it ended.
 */
async function endDecisions(
  manager: EntityManager,
  backlogId: number,
  which: DecisionSelection,
  reason: string,
  at: string,
): Promise<DecisionRecord[]> {
  if ('ids' in which && which.ids.length === 0) return [];
  const [selected, values] = selectionOf(which);
  const ended = await rows<DecisionRecord & { id: number }>(
    manager,
    `UPDATE backlog_decisions SET ended_at = :at, end_reason = :reason
       WHERE backlog_id = :backlogId AND ended_at IS NULL AND ${selected}
       RETURNING ${DECISION_COLUMNS}`,
    { ...values, backlogId, at, reason },
  );
  return ended.sort((a, b) => a.id - b.id);
}
