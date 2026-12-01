import type { Repository } from 'typeorm';
import type { BacklogTurnEntity } from '../backlog/planner.entities';
import { placeholders } from '../database/sql-placeholders';

/** What the statistics count of a backlog planner's turn: what it cost, its agent, and when its last launch ended. */
export type StatsTurnRow = Pick<
  BacklogTurnEntity,
  'id' | 'backlogId' | 'milestoneId' | 'runtime' | 'model' | 'effort' | 'tokensIn' | 'tokensOut' | 'usd'
> & {
  /** When the turn's last launch ended; the time it was created for a turn saved before that was stored. */
  finishedAt: string;
  /** Whether the turn is still running: it has no `finished_at` yet. */
  open: boolean;
};

/** A turn as the database gives it: SQLite answers `open` as 0 or 1. */
type StoredTurn = Omit<StatsTurnRow, 'open'> & { open: number | boolean };

const asTurn = ({ open, ...turn }: StoredTurn): StatsTurnRow => ({ ...turn, open: Boolean(open) });

/**
 * The turns that ended at `since` or later (every turn when null) and the turns of the milestones with these ids,
 * in one statement, oldest first.
 */
export async function statsTurns(
  turns: Repository<BacklogTurnEntity>,
  since: string | null,
  milestoneIds: number[],
): Promise<StatsTurnRow[]> {
  const ended = 'COALESCE(finished_at, created_at)';
  const wanted = [
    ...(since === null ? ['1'] : [`${ended} >= ?`]),
    ...(milestoneIds.length === 0 ? [] : [`milestone_id IN (${placeholders(milestoneIds)})`]),
  ];
  const stored: StoredTurn[] = await turns.manager.query(
    `SELECT id, backlog_id AS backlogId, milestone_id AS milestoneId, runtime, model, effort,
       tokens_in AS tokensIn, tokens_out AS tokensOut, usd, ${ended} AS finishedAt, finished_at IS NULL AS open
     FROM backlog_turns WHERE ${wanted.join(' OR ')} ORDER BY id`,
    [...(since === null ? [] : [since]), ...milestoneIds],
  );
  return stored.map(asTurn);
}

/** The turns with an id after `afterId` and the turns with the ids listed, in one statement, oldest first. */
export async function changedTurns(
  turns: Repository<BacklogTurnEntity>,
  afterId: number,
  openIds: number[],
): Promise<StatsTurnRow[]> {
  const wanted = ['id > ?', ...(openIds.length === 0 ? [] : [`id IN (${placeholders(openIds)})`])];
  const stored: StoredTurn[] = await turns.manager.query(
    `SELECT id, backlog_id AS backlogId, milestone_id AS milestoneId, runtime, model, effort,
       tokens_in AS tokensIn, tokens_out AS tokensOut, usd, COALESCE(finished_at, created_at) AS finishedAt,
       finished_at IS NULL AS open
     FROM backlog_turns WHERE ${wanted.join(' OR ')} ORDER BY id`,
    [afterId, ...openIds],
  );
  return stored.map(asTurn);
}

/** The highest turn id, 0 when there is none: the floor `changedTurns` starts from for figures counted just now. */
export async function lastTurnId(turns: Repository<BacklogTurnEntity>): Promise<number> {
  const [row]: Array<{ last: number }> = await turns.manager.query(
    'SELECT COALESCE(MAX(id), 0) AS last FROM backlog_turns',
  );
  return row?.last ?? 0;
}
