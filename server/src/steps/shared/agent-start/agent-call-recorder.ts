import { Injectable, Logger } from '@nestjs/common';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import { Clock } from '../../../core/clock';
import { backgroundWork, type WorkOwner } from '../../../core/runtime/background-work';
import type { AgentCallRow, CallStart, OpenScope, Tie } from '../../../history/agent-calls/agent-call';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import type { AgentLaunchRequest } from './agent-launch-request';
import { requestTextOf } from '../prompts/launch-text';
import { CallContexts } from './call-context';
import type { CallContext, CallSubject } from './call-context';
import { OpenCall } from './open-call';
import type { SpendBefore } from './open-call';

/** What the launcher says of a launch that the request does not carry. */
export interface CallOpening {
  /** The chat the launch resumes, or null for a new chat. */
  chatId: string | null;
  /** The row of the launch this one takes over from, after a provider limit. */
  replacesId?: number;
  /** The launch is a follow-up to an answer in the chat. */
  followUp?: boolean;
  /** The role's instructions the launch renders for its runtime; the log row records this text, so it is rendered once. */
  instructions?: string;
}

/** How a launch relates to the one before it in the same call: a follow-up to its answer, or the takeover of a limited one. */
export type CallLink = Omit<CallOpening, 'chatId'>;

const MINUTE_MS = 60_000;

/** The one writer of the log's rows for a launch: it opens the row, takes the requests, and ends the row on every path. */
@Injectable()
export class AgentCallRecorder {
  private readonly logger = new Logger(AgentCallRecorder.name);
  /** The calls whose rows are open, each with its own owner of their writes: a launch that starts reads the spend only once those are persisted. */
  private readonly open = new Map<OpenCall, WorkOwner>();

  constructor(
    private readonly calls: AgentCallRepository,
    private readonly runs: RunRepository,
    private readonly chat: BacklogChatRepository,
    private readonly contexts: CallContexts,
    private readonly clock: Clock,
  ) {}

  /** Opens the row of a launch, with the spend of its owner and the chat it resumes. */
  async begin(request: AgentLaunchRequest, opening: CallOpening): Promise<OpenCall> {
    const context = await this.contexts.resolve(request);
    const last = opening.chatId === null ? null : await this.calls.lastCallOfChat(opening.chatId);
    const draft = this.draft(
      request,
      context,
      {
        chatId: opening.chatId ?? undefined,
        resumed: opening.chatId !== null,
        previousId: last?.id,
        replacesId: opening.replacesId,
        chatIdleMin: last ? this.idleMinutes(last) : undefined,
        startReason: opening.followUp
          ? 'follow-up'
          : opening.replacesId !== undefined
            ? 'failover'
            : context.startReason,
      },
      opening.instructions,
    );
    await Promise.all([...this.open.values()].map((work) => work.settled()));
    const before = await this.spendBefore(context, last);
    const id = await this.calls.open(draft);
    // The ties its events name are known before the call runs, so a call that dies keeps them.
    if (request.call?.ties) {
      await this.calls.setTies(id, await request.call.ties(undefined));
    }
    const work = backgroundWork.owner('OpenCall');
    const call = new OpenCall(id, before, draft, this.calls, this.clock, this.logger, work, (ended) =>
      this.open.delete(ended),
    );
    this.open.set(call, work);
    return call;
  }

  /** Writes the row of a start the door refused, with its reason. */
  async refused(request: AgentLaunchRequest, reason: string): Promise<void> {
    const draft = this.draft(
      request,
      await this.contexts.resolve(request),
      { resumed: false },
      request.instructionsFor?.(request.runtime),
    );
    const id = await this.calls.open(draft);
    await this.calls.finish(id, {
      endKind: 'refused',
      refusedReason: reason,
      finishedAt: draft.startedAt,
      durationMs: 0,
      responseText: '',
    });
  }

  /** Ends the rows a dead process left open in the scope. Their streamed cost stays. */
  closeLeftOpen(scope: OpenScope): Promise<void> {
    return this.calls.closeLeftOpen(scope, this.clock.iso());
  }

  /** Sets the ties of the launch's rows from the value its result block held. */
  setTies(id: number, ties: Tie[]): Promise<void> {
    return this.calls.setTies(id, ties);
  }

  private draft(
    request: CallSubject & Pick<AgentLaunchRequest, 'runtime' | 'model' | 'effort' | 'prompt'>,
    context: CallContext,
    own: Partial<CallStart> & { resumed: boolean },
    instructions: string | undefined,
  ): CallStart {
    return {
      kind: 'call',
      startedAt: this.clock.iso(),
      runKey: context.owner === 'run' ? context.key : undefined,
      turnKey: context.owner === 'turn' ? context.key : undefined,
      backlog: context.backlog,
      taskSlug: context.taskSlug,
      epicKey: context.epicKey,
      step: context.step,
      plannerLevel: context.plannerLevel,
      purpose: context.purpose,
      startReason: context.startReason,
      attemptId: context.attemptId,
      runtime: request.runtime,
      model: request.model,
      effort: request.effort,
      requestText: requestTextOf(request.prompt, instructions),
      ...own,
    };
  }

  private idleMinutes(last: AgentCallRow): number {
    const since = Date.parse(last.finishedAt || last.startedAt);
    return Math.max(0, (this.clock.now() - since) / MINUTE_MS);
  }

  private async runSpend(key: string): Promise<number> {
    return (await this.runs.findRun(key))?.spentUsd ?? 0;
  }

  private async turnSpend(key: string): Promise<number> {
    return (await this.chat.findTurn(key))?.usd ?? 0;
  }

  private async spendBefore(context: CallContext, last: AgentCallRow | null): Promise<SpendBefore> {
    const spentUsd = await (context.owner === 'turn' ? this.turnSpend(context.key) : this.runSpend(context.key));
    const reported =
      last && last.reportedUsd !== null && last.reportedTokensIn !== null && last.reportedTokensOut !== null
        ? { usd: last.reportedUsd, tokensIn: last.reportedTokensIn, tokensOut: last.reportedTokensOut }
        : NO_USAGE;
    return { spentUsd, prior: reported };
  }
}
