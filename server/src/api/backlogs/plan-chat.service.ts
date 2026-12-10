import { stepRuns } from '../../contract/states/waits';
import { BadRequestException, ConflictException, Injectable, Optional } from '@nestjs/common';
import { Clock } from '../../core/clock';
import type { CommandReceipt } from '../../contract/commands/command';
import type { AnswerSource, FlowView } from '../../contract/api';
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
  ): Promise<FlowView & CommandReceipt> {
    return this.route(key, message, author, true, idempotencyKey, attachments);
  }

  /** A message for the run's planner, whatever the run's open items: it is never the answer to a question. */
  async sendToPlanner(
    key: string,
    message: string | undefined,
    author: string | null,
    idempotencyKey?: string,
  ): Promise<FlowView & CommandReceipt> {
    return this.route(key, message, author, false, idempotencyKey);
  }

  private async route(
    key: string,
    message: string | undefined,
    author: string | null,
    mayAnswer: boolean,
    idempotencyKey?: string,
    attachments?: string[],
  ): Promise<FlowView & CommandReceipt> {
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
      return this.route(view.parentKey, `About ${run.taskId}: ${text}`, author, mayAnswer, idempotencyKey, attachments);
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
    const options = { idempotencyKey: idempotencyKey?.trim() || undefined, actor: author };
    if (turn === 'answer' && mayAnswer) {
      const sent = await this.commands.submit<FlowView>(
        'answer',
        key,
        { ...payload, source: 'person' satisfies AnswerSource },
        options,
      );
      await this.store.appendEntry(key, this.entry(sent.receipt.commandId, payload, 'taken'));
      return { ...sent.value, ...sent.receipt };
    }
    const sent = await this.commands.submit<FlowView>('plan-chat', key, payload, options);
    return { ...sent.value, ...sent.receipt };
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
