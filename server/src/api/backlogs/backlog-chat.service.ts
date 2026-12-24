import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { BACKLOG_EVENTS_SHOWN } from '../../contract/backlog/backlog';
import { chatNamed } from '../../contract/backlog/chat-names';
import type { BacklogChatView, BacklogMessageView } from '../../contract/backlog/chat';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { AttachmentStore } from '../../history/files/attachment-store';
import { backlogMessageKey } from '../../history/backlog/message-key';
import { LiveHub } from '../../live/live.hub';
import { withFilePaths } from '../files/run-files';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { BacklogActionSupport } from '../../pipeline/backlog/actions/action-support';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { eventViewsOf } from '../../pipeline/backlog/view-rows';
import { checkText } from '../../pipeline/backlog/scheduling/rules';
import { BacklogPlanner, NoFailedTurn } from '../../pipeline/backlog/planner/backlog-planner';
import { messageView, turnView } from '../../pipeline/backlog/planner/views';
import type { BacklogMessageRecord, BacklogTurnRecord } from '../../history/backlog/writers';

/** A message as the chat shows it, with the route that opens each of its files. */
function shownMessage(
  backlogId: number,
  record: BacklogMessageRecord,
  turns?: BacklogTurnRecord[],
): BacklogMessageView {
  const view = messageView(record, turns);
  return view.attachments
    ? { ...view, attachments: withFilePaths(backlogMessageKey(backlogId), view.attachments) }
    : view;
}

/** How many of the latest messages the chat answer carries; the answer says how many older ones it leaves out. */
const SHOWN_MESSAGES = 100;

/** The conversation of a backlog with its planner: a person's messages in, the messages and the turns out. */
@Injectable()
export class BacklogChatService {
  constructor(
    private readonly support: BacklogActionSupport,
    private readonly chats: BacklogChatRepository,
    private readonly planner: BacklogPlanner,
    private readonly files: AttachmentStore,
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /** The owner's message, stored once per request; a newly stored message is shown live and wakes the planner. */
  async post(
    actor: string | null,
    name: string,
    text: unknown,
    idempotencyKey?: string,
    attachments?: string[],
  ): Promise<BacklogChatView> {
    const { backlog } = await this.support.owned(actor, name);
    const clean = checkText(text, 'the message');
    const key = `message-${idempotencyKey?.trim() || randomUUID()}`;
    const refs = await this.files.claim(backlogMessageKey(backlog.id as number), attachments);
    const stored = await this.chats.addPersonMessage(backlog.id as number, clean, key, refs);
    if (stored) {
      this.live?.backlog({ backlog: name, message: shownMessage(backlog.id as number, stored) });
      this.planner.wake(backlog.id as number);
    }
    return this.chat(name);
  }

  async chat(name: string): Promise<BacklogChatView> {
    const backlog = await this.support.load(name);
    const id = backlog.id as number;
    const recent = await this.chats.lastMessages(id, SHOWN_MESSAGES);
    const last = await this.chats.lastTurnOf(id);
    const events = eventViewsOf(await this.backlogs.events(id, BACKLOG_EVENTS_SHOWN));
    const messages = recent.messages.map((message) => shownMessage(id, message, last ? [last] : []));
    const named = chatNamed(events, messages);
    return {
      messages,
      older: recent.older,
      lastTurn: last ? turnView(last) : null,
      events,
      tasks: await this.queries.chatNames(id, named),
    };
  }

  /** The owner reruns the failed turn with the items it took. */
  async resume(actor: string | null, name: string): Promise<BacklogChatView> {
    await this.support.owned(actor, name);
    try {
      await this.planner.resume(name);
    } catch (error) {
      if (error instanceof NoFailedTurn) throw new NotFoundException(error.message);
      if (error instanceof SwarmloopError) throw new ConflictException(error.message);
      throw error;
    }
    return this.chat(name);
  }
}
