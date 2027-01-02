import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { In, IsNull, Not } from 'typeorm';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { Clock } from '../../core/clock';
import type { TurnStatus } from '../../contract/backlog/chat';
import { BacklogEventEntity, MilestoneEntity } from './backlog.entities';
import { BacklogMessageEntity, BacklogTurnEntity } from './planner.entities';
import { messageTotalOf } from './rows/message-total';
import { toMessage, toTurn, type BacklogMessageRecord, type BacklogTurnRecord } from './rows/message-writers';
import { messageWritersOn } from './rows/message-writers';
import { toEvent, type BacklogEventRecord } from './writers';
import { rows as readRows, write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import { PLANNER_STEP } from '../../contract/steps/steps';
import { addToQuarter, type QuarterSplit } from '../kept-figures/figure-writes';
import { keepPersonMessage } from '../kept-figures/person-messages';

/** The record of what a person or the planner did is state the planner reads, never an event that wakes it. */
const ACTION_RECORD = 'action';

/** Matches the rows no turn has taken, and the rows of the given turns when there are any. */
function waiting<Match extends object>(match: Match, from: string[]) {
  return from.length === 0
    ? { ...match, turn: IsNull() }
    : [
        { ...match, turn: IsNull() },
        { ...match, turn: In(from) },
      ];
}

/** What a turn's quarter row is split by: its backlog and milestone, the planner step and the agent of its last launch. */
function turnSplit(turn: BacklogTurnRecord): QuarterSplit {
  return {
    backlogId: turn.backlogId,
    milestoneId: turn.milestoneId ?? null,
    step: PLANNER_STEP,
    runtime: turn.runtime ?? '',
    model: turn.model ?? '',
    effort: turn.effort ?? '',
  };
}

/** The spend and tokens of a turn, as a quarter row adds them. */
function spendOf(turn: Pick<BacklogTurnRecord, 'usd' | 'tokensIn' | 'tokensOut'>) {
  return { usd: turn.usd ?? 0, tokensIn: turn.tokensIn ?? 0, tokensOut: turn.tokensOut ?? 0 };
}

/** One visit for a turn that named a model or spent: a turn that did neither is no visit of the planner step. */
function visitOf(turn: { model?: string | null }, spent: { usd: number; tokensIn: number; tokensOut: number }): number {
  return (turn.model ?? '') !== '' || spent.tokensIn + spent.tokensOut > 0 || spent.usd > 0 ? 1 : 0;
}

/** A person's messages and events that no turn has taken, together. */
interface WaitingItems {
  messages: BacklogMessageRecord[];
  events: BacklogEventRecord[];
}

/** The last messages of a conversation, oldest first, and how many came before them. */
interface RecentMessages {
  messages: BacklogMessageRecord[];
  older: number;
}

/** The conversation of each backlog with its planner, its turns, and the items that wait for a turn. */
@Injectable()
export class BacklogChatRepository {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  /** Writes a person's message once per key, and keeps it as a person message in the same transaction; null when the key was written before. */
  async addPersonMessage(
    backlogId: number,
    text: string,
    key: string,
    attachments: AttachmentRef[],
  ): Promise<BacklogMessageRecord | null> {
    const createdAt = this.clock.iso();
    return transaction(this.dataSource, async (manager) => {
      const stored = await messageWritersOn(manager).addMessage({
        backlogId,
        messageKey: key,
        author: 'person',
        kind: 'message',
        text,
        proposes: null,
        turn: null,
        attachments,
        offers: [],
        createdAt,
      });
      if (!stored) return null;
      await keepPersonMessage(manager, createdAt, { backlogId });
      return toMessage(await manager.findOneOrFail(BacklogMessageEntity, { where: { backlogId, messageKey: key } }));
    });
  }

  async lastMessages(backlogId: number, count: number): Promise<RecentMessages> {
    const manager = this.dataSource.manager;
    const rows = await manager.find(BacklogMessageEntity, {
      where: { backlogId },
      order: { id: 'DESC' },
      take: count,
    });
    const total = await messageTotalOf(manager, backlogId);
    return { messages: rows.reverse().map(toMessage), older: total - rows.length };
  }

  /** The person's messages and the events no turn has taken, and those of the given failed turns, which wait with them. */
  async waitingItems(backlogId: number, from: string[] = []): Promise<WaitingItems> {
    const manager = this.dataSource.manager;
    const messages = await manager.find(BacklogMessageEntity, {
      where: waiting({ backlogId, author: 'person' }, from),
      order: { id: 'ASC' },
    });
    const events = await manager.find(BacklogEventEntity, {
      where: waiting({ backlogId, kind: Not(ACTION_RECORD) }, from),
      order: { id: 'ASC' },
    });
    return { messages: messages.map(toMessage), events: events.map(toEvent) };
  }

  /** Gives every waiting message and event, and those of the given failed turns, to the turn, together. Returns what the turn took. */
  async takeInto(backlogId: number, turnKey: string, from: string[] = []): Promise<WaitingItems> {
    return transaction(this.dataSource, async (manager) => {
      await manager.update(BacklogMessageEntity, waiting({ backlogId, author: 'person' }, from), { turn: turnKey });
      await manager.update(BacklogEventEntity, waiting({ backlogId, kind: Not(ACTION_RECORD) }, from), {
        turn: turnKey,
      });
      return this.itemsOfTurn(turnKey, manager);
    });
  }

  async itemsOfTurn(turnKey: string, manager = this.dataSource.manager): Promise<WaitingItems> {
    const messages = await manager.find(BacklogMessageEntity, {
      where: { turn: turnKey, author: 'person' },
      order: { id: 'ASC' },
    });
    const events = await manager.find(BacklogEventEntity, { where: { turn: turnKey }, order: { id: 'ASC' } });
    return { messages: messages.map(toMessage), events: events.map(toEvent) };
  }

  /**
   * The person's messages that a milestone came from, whole and oldest first: the ones the turn that proposed it took,
   * and every one a turn took since it was made. Three small reads by the indexes of the milestone and of the person's messages (its row, then the messages by its turn and by its time); a milestone made
   * on the page has no proposing turn, so it holds those since it was made.
   */
  async milestonePersonMessages(backlogId: number, number: number): Promise<BacklogMessageRecord[]> {
    const manager = this.dataSource.manager;
    const milestone = await manager.findOne(MilestoneEntity, {
      select: { proposedTurn: true, createdAt: true },
      where: { backlogId, number },
    });
    if (milestone === null) return [];
    // Each range is one index range of the person's taken messages, read with the turn or the time as a value.
    const taken = () =>
      manager
        .createQueryBuilder(BacklogMessageEntity, 'message')
        .where('message.backlogId = :backlogId', { backlogId })
        .andWhere("message.author = 'person' AND message.turn IS NOT NULL");
    const proposed =
      milestone.proposedTurn === null || milestone.proposedTurn === undefined
        ? []
        : await taken().andWhere('message.turn = :turn', { turn: milestone.proposedTurn }).getMany();
    const since = await taken().andWhere('message.createdAt >= :since', { since: milestone.createdAt }).getMany();
    const found = [...new Map([...proposed, ...since].map((row) => [row.id, row])).values()].sort(
      (first, second) => first.id - second.id,
    );
    return found.map(toMessage);
  }

  saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord> {
    return messageWritersOn(this.dataSource.manager).saveTurn(record);
  }

  /**
   * Saves the fields a launch gives the turn over its stored row, and when its last launch ended, and keeps the turn's
   * place in its quarters in the same transaction: the whole turn sits at the end of its last launch, under its last
   * agent, as the one-time fill puts it. What the turn's last finish put in, kept on its row, is taken out first, so a
   * turn that runs again moves its figures whatever the call log added to its row since.
   * The turn's usd and tokens are the call log's, so the save does not write them.
   */
  async finishLaunch(previous: BacklogTurnRecord, fields: Partial<BacklogTurnRecord>): Promise<BacklogTurnRecord> {
    const finishedAt = this.clock.iso();
    return transaction(this.dataSource, async (manager) => {
      const stored = await manager.findOne(BacklogTurnEntity, { where: { turnKey: previous.turnKey } });
      if (stored) await this.takeOutPlaced(manager, toTurn(stored));
      const saved = await messageWritersOn(manager).saveTurn({
        ...(stored ? toTurn(stored) : previous),
        ...fields,
        finishedAt,
      });
      // A turn that named a model or spent is a visit, and one that ran an agent.
      const visits = visitOf(saved, spendOf(saved));
      await addToQuarter(manager, finishedAt, turnSplit(saved), { ...spendOf(saved), visits, agentVisits: visits });
      await write(
        manager,
        `UPDATE backlog_turns SET placed_usd = :usd, placed_tokens_in = :tokensIn, placed_tokens_out = :tokensOut
         WHERE id = :id`,
        { id: saved.id as number, ...spendOf(saved) },
      );
      return saved;
    });
  }

  /** Takes out of its quarter row what the turn's last finish put in, its visit included, at the time and under the agent of that finish. */
  private async takeOutPlaced(manager: EntityManager, turn: BacklogTurnRecord): Promise<void> {
    const [placed] = await readRows<Required<Pick<BacklogTurnRecord, 'usd' | 'tokensIn' | 'tokensOut'>>>(
      manager,
      `SELECT placed_usd AS usd, placed_tokens_in AS "tokensIn", placed_tokens_out AS "tokensOut"
       FROM backlog_turns WHERE id = :id`,
      { id: turn.id as number },
    );
    // A turn that put in a visit put in something; one that put in nothing has nothing to take out.
    const visits = placed ? visitOf(turn, placed) : 0;
    if (!placed || visits === 0) return;
    await addToQuarter(manager, turn.finishedAt ?? turn.createdAt, turnSplit(turn), {
      usd: -placed.usd,
      tokensIn: -placed.tokensIn,
      tokensOut: -placed.tokensOut,
      visits: -visits,
      agentVisits: -visits,
    });
  }

  async findTurn(turnKey: string): Promise<BacklogTurnRecord | null> {
    const row = await this.dataSource.manager.findOne(BacklogTurnEntity, { where: { turnKey } });
    return row ? toTurn(row) : null;
  }

  async turnsByStatus(statuses: TurnStatus[]): Promise<BacklogTurnRecord[]> {
    const rows = await this.dataSource.manager.find(BacklogTurnEntity, {
      where: { status: In(statuses) },
      order: { id: 'ASC' },
    });
    return rows.map(toTurn);
  }

  /** The seen state of the backlog's newest turn that has one, else null. */
  async lastSeenState(backlogId: number): Promise<string | null> {
    const row = await this.dataSource.manager.findOne(BacklogTurnEntity, {
      where: { backlogId, seenState: Not(IsNull()) },
      order: { id: 'DESC' },
    });
    return row?.seenState ?? null;
  }

  /** The turns of one backlog, oldest first. */
  async turnsOf(backlogId: number): Promise<BacklogTurnRecord[]> {
    const rows = await this.dataSource.manager.find(BacklogTurnEntity, { where: { backlogId }, order: { id: 'ASC' } });
    return rows.map(toTurn);
  }

  /** The newest turn of one backlog by id; null when it has had none. */
  async lastTurnOf(backlogId: number): Promise<BacklogTurnRecord | null> {
    const row = await this.dataSource.manager.findOne(BacklogTurnEntity, {
      where: { backlogId },
      order: { id: 'DESC' },
    });
    return row ? toTurn(row) : null;
  }

  /** The backlogs that have a person's message or an event no turn has taken, in id order. */
  async backlogsWithWaitingWork(): Promise<number[]> {
    const manager = this.dataSource.manager;
    const select = { backlogId: true };
    const messages = await manager.find(BacklogMessageEntity, { select, where: waiting({ author: 'person' }, []) });
    const events = await manager.find(BacklogEventEntity, { select, where: waiting({ kind: Not(ACTION_RECORD) }, []) });
    const ids = new Set([...messages, ...events].map((item) => item.backlogId));
    return [...ids].sort((left, right) => left - right);
  }

  /**
   * The slugs of merged tasks whose `task-merged` event no finished turn has handled yet, by backlog, in the order of
   * the events. A backlog with none has an empty list. It is one statement whatever the number of backlogs, and it reads
   * only the events no turn has taken and those of the turns that are not done.
   */
  async unhandledMergedSlugsOf(backlogIds: readonly number[]): Promise<Map<number, string[]>> {
    const slugs = new Map<number, string[]>(backlogIds.map((id) => [id, []]));
    if (backlogIds.length === 0) return slugs;
    const events = await readRows<{ backlogId: number; facts: string }>(
      this.dataSource.manager,
      `SELECT merged."backlogId", merged."facts"
         FROM (
           SELECT event.id AS id, event.backlog_id AS "backlogId", event.facts AS "facts"
             FROM backlog_events event
             WHERE event.backlog_id = ANY(:backlogIds) AND event.kind = 'task-merged' AND event.turn IS NULL
           UNION ALL
           SELECT event.id AS id, event.backlog_id AS "backlogId", event.facts AS "facts"
             FROM backlog_events event
             WHERE event.backlog_id = ANY(:backlogIds) AND event.kind = 'task-merged' AND event.turn IN (
               SELECT turn.turn_key FROM backlog_turns turn
                 WHERE turn.backlog_id = ANY(:backlogIds) AND turn.status <> 'done')) merged
         ORDER BY merged.id`,
      { backlogIds: [...backlogIds] },
    );
    for (const event of events) {
      const slug = (JSON.parse(event.facts) as Record<string, string>).slug;
      if (slug !== undefined) slugs.get(Number(event.backlogId))?.push(slug);
    }
    return slugs;
  }
}
