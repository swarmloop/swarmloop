import type { EntityManager } from 'typeorm';
import type { MessageAuthor, MessageKind, StartOffer, TurnStatus } from '../../../contract/backlog/chat';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import { BacklogMessageEntity, BacklogTurnEntity } from '../planner.entities';
import { insertedOnce } from '../../database/transaction';
import { noteMessage } from './change-times';
import { changeMessageTotal } from './message-total';
import { saveRow } from './save-row';

export interface BacklogMessageRecord {
  id?: number;
  backlogId: number;
  /** One message is written once per backlog and key. */
  messageKey: string;
  author: MessageAuthor;
  kind: MessageKind;
  text: string;
  /** The key of the turn the message belongs to; empty while it waits. */
  turn: string | null;
  /** The files a person sent with the message; planner messages have none. */
  attachments: AttachmentRef[];
  /** The starts the planner offers with the message; a person's message has none. */
  offers: StartOffer[];
  createdAt: string;
}

export interface BacklogTurnRecord {
  id?: number;
  backlogId: number;
  turnKey: string;
  status: TurnStatus;
  /** Why a turn failed or waits, in plain words. */
  reason: string;
  nextTryAt: string | null;
  createdAt: string;
  /** What the turn's agent visits used; unset until the turn launches. */
  runtime?: string;
  model?: string;
  effort?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  usd?: number;
  durationMs?: number;
  /** The state the planner chat has seen once this turn is answered; null on a turn that never set it. */
  seenState?: string | null;
  /** The id of the milestone that was active when the turn started; null when none was. */
  milestoneId?: number | null;
  /** When the turn's last launch ended; null or unset for a turn saved before it. */
  finishedAt?: string | null;
  /** The digest of the brief the turn's agent started on, written by the door; null or unset on a turn that never launched. */
  inputDigest?: string | null;
}

export function toMessage(row: BacklogMessageEntity): BacklogMessageRecord {
  return {
    ...row,
    author: row.author as MessageAuthor,
    kind: row.kind as MessageKind,
    attachments: JSON.parse(row.attachments) as AttachmentRef[],
    // A message stored before milestones stopped being offered may hold a milestone offer: it is no offer now and shows as its text.
    offers: (JSON.parse(row.offers) as Partial<StartOffer>[]).filter((offer): offer is StartOffer => 'task' in offer),
  };
}

export function toTurn(row: BacklogTurnEntity): BacklogTurnRecord {
  return { ...row, status: row.status as TurnStatus };
}

interface MessageWriters {
  /** Writes the message once per backlog and key; false when the key was written before. */
  addMessage(record: BacklogMessageRecord): Promise<boolean>;
  saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord>;
}

/** The chat writes of a backlog: the messages and the planner's turns. */
export function messageWritersOn(manager: EntityManager): MessageWriters {
  return {
    async addMessage(record: BacklogMessageRecord): Promise<boolean> {
      return insertedOnce(manager, async (inner) => {
        await inner.insert(BacklogMessageEntity, {
          ...record,
          attachments: JSON.stringify(record.attachments),
          offers: JSON.stringify(record.offers),
        });
        await noteMessage(inner, record.backlogId, record.createdAt);
        await changeMessageTotal(inner, record.backlogId, 1);
      });
    },
    async saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord> {
      // A field a turn does not set yet stays out of the insert, so the column keeps its default.
      if (!record.id) {
        return toTurn(
          await saveRow(manager, BacklogTurnEntity, { ...record, id: record.id as number } as BacklogTurnEntity),
        );
      }
      // The call log keeps the turn's usd and tokens as its requests arrive, so an update never writes them.
      const { usd: _usd, tokensIn: _in, tokensOut: _out, ...fields } = record;
      await saveRow(manager, BacklogTurnEntity, fields as BacklogTurnEntity);
      return toTurn(await manager.findOneByOrFail(BacklogTurnEntity, { id: record.id }));
    },
  };
}
