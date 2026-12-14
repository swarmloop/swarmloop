import { Injectable } from '@nestjs/common';
import type { StartBy } from '../../../core/errors/pipeline-result';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import type { BacklogTurnRecord } from '../../../history/backlog/rows/message-writers';
import type { ChainRefusal } from '../agent-start/start-refused';
import { textDigest } from './visit-input';

/** What the door is told of a backlog planner turn's start. */
export interface TurnStart {
  backlogId: number;
  turnKey: string;
  by: StartBy;
  /** The brief the turn's agent starts on: the input the turn is compared by. */
  brief: string;
}

/** The words a person reads when a turn is not started on the input of the last turn. */
const SAME_INPUT = "Not started again: same input as the planner's last turn";

/**
 * Whether the digest is the one of the backlog's last turn that ended on its own: the last by id, among the turns other
 * than `turnKey` that are applied or done and have a digest. A running, waiting or failed turn is not compared.
 */
export function sameAsLastTurn(turns: BacklogTurnRecord[], turnKey: string, digest: string): boolean {
  const last = turns
    .filter(
      (turn) => turn.turnKey !== turnKey && (turn.status === 'applied' || turn.status === 'done') && turn.inputDigest,
    )
    .at(-1);
  return last?.inputDigest === digest;
}

/** The input check of a backlog planner turn: the door's same-input refusal and start record for a turn. */
@Injectable()
export class TurnInput {
  constructor(private readonly chat: BacklogChatRepository) {}

  /** The refusal of a turn whose brief has the input of the backlog's last finished turn, or null. */
  async refusal(start: TurnStart): Promise<ChainRefusal | null> {
    const turns = await this.chat.turnsOf(start.backlogId);
    if (!sameAsLastTurn(turns, start.turnKey, this.digest(start))) return null;
    return { message: SAME_INPUT, question: { from: 'backlog-plan', text: SAME_INPUT }, startLevel: 0 };
  }

  /** Records on the turn's row the digest of the brief it starts on. */
  async note(start: TurnStart): Promise<void> {
    const stored = await this.chat.findTurn(start.turnKey);
    if (stored) await this.chat.saveTurn({ ...stored, inputDigest: this.digest(start) });
  }

  private digest(start: TurnStart): string {
    return textDigest('', [start.brief]);
  }
}
