import type { Repository } from 'typeorm';
import type { BacklogTurnEntity } from '../backlog/planner.entities';
import { rows } from '../database/raw-query';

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

/** A turn as the database gives it: `open` is 0 or 1. */
type StoredTurn = Omit<StatsTurnRow, 'open'> & { open: number };

const asTurn = ({ open, ...turn }: StoredTurn): StatsTurnRow => ({ ...turn, open: Boolean(open) });

/** The turns that ended at `since` or later (every turn when null), in one statement, oldest first. */
export async function statsTurns(turns: Repository<BacklogTurnEntity>, since: string | null): Promise<StatsTurnRow[]> {
  const ended = 'COALESCE(finished_at, created_at)';
  const stored = await rows<StoredTurn>(
    turns.manager,
    `SELECT id, backlog_id AS "backlogId", milestone_id AS "milestoneId", runtime, model, effort,
       tokens_in AS "tokensIn", tokens_out AS "tokensOut", usd, ${ended} AS "finishedAt",
       CASE WHEN finished_at IS NULL THEN 1 ELSE 0 END AS open
     FROM backlog_turns WHERE ${since === null ? 'TRUE' : `${ended} >= :since`} ORDER BY id`,
    { since },
  );
  return stored.map(asTurn);
}
