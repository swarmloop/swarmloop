import { stepRuns } from '../../contract/states/waits';
import { BadRequestException, ConflictException, Injectable, Optional } from '@nestjs/common';
import { Clock } from '../../core/clock';
import type { AnswerSource, FlowView } from '../../contract/api';
import type { CommandType } from '../../contract/commands/command';
import type { AttachmentRef } from '../../contract/documents/attachments';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { AttachmentStore } from '../../history/files/attachment-store';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { RunRepository } from '../../history/runs/run.repository';
import { CommandService } from '../../pipeline/commands/command.service';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PlannerTurns } from '../../pipeline/planner/turns';
import { messageTurn, waitingItems } from '../../pipeline/planner/plan-chat-route';
import { requireRun, RunQueriesService } from '../run-queries/run-queries.service';
import { dispatchCommand, type DispatchAnswer } from '../run-commands/run-command-dispatch';

/** What a message of a person is stored as: its text, the login that sent it and the files it came with. */
interface MessagePayload extends Record<string, unknown> {
  message: string;
  author?: string;
  attachments?: AttachmentRef[];
}

/** A person's message to the planner of a run: where it goes is decided by the run's place. */
@Injectable()
export class PlanChatService {
  constructor(
    private readonly runs: RunRepository,
    private readonly queries: RunQueriesService,
    private readonly commands: CommandService,
    private readonly store: PlanChatStore,
    private readonly turns: PlannerTurns,
    private readonly files: AttachmentStore,
    private readonly clock: Clock,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  /** Checks the message against the run, then sends it as the command for its place: the answer while a question waits. */
  async send(
    key: string,
    message: string | undefined,
    author: string | null,
    idempotencyKey?: string,
    attachments?: string[],
  ): Promise<DispatchAnswer<FlowView>> {
    return this.route(key, message, author, 'person', idempotencyKey, attachments);
  }

  /**
   * A message for the run's planner, whatever the run's open items: it is never the answer to a question. The planner
   * waits for the command's end, so its caller never takes a message as delivered while it is still at work.
   */
  async sendToPlanner(
    key: string,
    message: string | undefined,
    author: string | null,
    idempotencyKey?: string,
  ): Promise<DispatchAnswer<FlowView>> {
    return this.route(key, message, author, 'planner', idempotencyKey);
  }

  private async route(
    key: string,
    message: string | undefined,
    author: string | null,
    from: 'person' | 'planner',
    idempotencyKey?: string,
    attachments?: string[],
  ): Promise<DispatchAnswer<FlowView>> {
    const text = message?.trim();
    if (!text) {
      throw new BadRequestException('message is missing');
    }
    const run = await requireRun(this.runs, key);
    const view = await this.queries.flow(key);
    const turn = messageTurn(run, {
      state: view.state,
      reason: view.stateReason,
      outcome: view.outcome,
      parentKey: view.parentKey,
      openItems: waitingItems(view.items),
    });
    if (turn === 'to-parent' && view.parentKey) {
      return this.route(view.parentKey, `About ${run.taskId}: ${text}`, author, from, idempotencyKey, attachments);
    }
    if (turn === 'follow-up' || turn === 'to-parent') {
      const ended = view.outcome === 'merged' || view.outcome === 'closed' ? view.outcome : 'removed';
      throw new ConflictException(`${key} is ${ended}: start a follow-up run`);
    }
    const refs = await this.files.claim(key, attachments);
    const payload: MessagePayload = {
      message: text,
      ...(author ? { author } : {}),
      ...(refs.length > 0 ? { attachments: refs } : {}),
    };
    if (turn === 'answer' && from === 'person') {
      return this.command(
        'answer',
        key,
        { ...payload, source: 'person' satisfies AnswerSource },
        from,
        idempotencyKey,
        author,
      );
    }
    return this.command('plan-chat', key, payload, from, idempotencyKey, author);
  }

  /** A person's command is answered as taken while it is still at work; a planner's waits for the command's end. */
  private command(
    type: CommandType,
    key: string,
    payload: Record<string, unknown>,
    from: 'person' | 'planner',
    idempotencyKey: string | undefined,
    actor: string | null,
  ): Promise<DispatchAnswer<FlowView>> {
    if (from === 'person') {
      return dispatchCommand<FlowView>(this.commands, type, key, payload, idempotencyKey, { actor });
    }
    return this.commands
      .submit<FlowView>(type, key, payload, { idempotencyKey: idempotencyKey?.trim() || undefined, actor })
      .then(({ value, receipt }) => ({ ...value, ...receipt }));
  }

  /** The `answer` command's record of the person's message: stored once its answer is given, keyed by the command id. */
  async recordAnswer(key: string, payload: Record<string, unknown>, commandId: string): Promise<void> {
    await this.store.appendEntry(key, this.entry(commandId, payload as MessagePayload, 'taken'));
  }

  /**
   * The `plan-chat` command: stores the message as pending and offers it to the planner's turns. When no driver holds
   * the run and it is not running, the message is taken now, in a turn of its own; otherwise it waits for the driver's
   * next hop or the plan step.
   */
  async record(key: string, payload: Record<string, unknown>, commandId: string): Promise<FlowView> {
    const entry = this.entry(commandId, payload as MessagePayload, 'pending');
    await this.store.appendEntry(key, entry);
    this.turns.offer(key, { id: entry.key, at: entry.at, text: entry.text });
    const view = await this.queries.flow(key);
    const run = await this.runs.findRun(key);
    if (run && !this.runs.held(run) && !stepRuns(view.state, view.stateReason)) this.pipeline?.takeMessages(key);
    return view;
  }

  private entry(commandId: string, payload: MessagePayload, state: PlanChatEntry['state']): PlanChatEntry {
    return {
      key: `message-${commandId}`,
      role: 'person',
      ...(payload.author ? { author: payload.author } : {}),
      text: payload.message,
      ...(payload.attachments ? { attachments: payload.attachments } : {}),
      at: this.clock.iso(),
      state,
    };
  }
}
