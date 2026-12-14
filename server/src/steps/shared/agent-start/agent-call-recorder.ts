import { Injectable, Logger } from '@nestjs/common';
import type { PricedRequest } from '../../../agent/stream/request-usage';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import { Clock } from '../../../core/clock';
import type { AgentCallRow, CallStart, ModelUsage, OpenScope, Tie } from '../../../history/agent-calls/agent-call';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import type { AgentLaunchRequest } from './agent-launch-request';
import { CallContexts } from './call-context';
import type { CallContext, CallSubject } from './call-context';
import { OpenCall } from './open-call';
import type { SpendBefore } from './open-call';
import { finalCorrections, finalHolders, uncountedUsage } from '../limits/uncounted-usage';

/** What the launcher says of a launch that the request does not carry. */
export interface CallOpening {
  /** The chat the launch resumes, or null for a new chat. */
  chatId: string | null;
  /** The row of the launch this one takes over from, after a provider limit. */
  replacesId?: number;
  /** The launch is a follow-up to an answer in the chat. */
  followUp?: boolean;
}

/** How a launch relates to the one before it in the same call: a follow-up to its answer, or the takeover of a limited one. */
export type CallLink = Omit<CallOpening, 'chatId'>;

const MINUTE_MS = 60_000;

/** The one writer of the log's rows for a launch: it opens the row, takes the requests, and ends the row on every path. */
@Injectable()
export class AgentCallRecorder {
  private readonly logger = new Logger(AgentCallRecorder.name);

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
    const draft = this.draft(request, context, {
      chatId: opening.chatId ?? undefined,
      resumed: opening.chatId !== null,
      previousId: last?.id,
      replacesId: opening.replacesId,
      chatIdleMin: last ? this.idleMinutes(last) : undefined,
      startReason: opening.followUp ? 'follow-up' : opening.replacesId !== undefined ? 'failover' : context.startReason,
    });
    const before = await this.spendBefore(context, opening.chatId, last);
    const id = await this.calls.open(draft);
    // The ties its events name are known before the call runs, so a call that dies keeps them.
    if (request.call?.ties) {
      await this.calls.setTies(id, await request.call.ties(undefined));
    }
    return new OpenCall(id, before, draft, this.calls, this.clock, this.logger);
  }

  /** Writes the row of a start the door refused, with its reason. */
  async refused(request: AgentLaunchRequest, reason: string): Promise<void> {
    const draft = this.draft(request, await this.contexts.resolve(request), { resumed: false });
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

  /**
   * Counts the requests of an attempt's stream that no server read while they streamed: a container that outlived a
   * restart kept making them. What the attempt's rows for the step do not count yet goes on the attempt's last row
   * no visit holds; an attempt with no such row (the old process died before opening one) gets a row of its own. When
   * the requests hold the CLI's final usage (`final`), each model's difference to what the rows count, which may be
   * negative, goes to the row that counted the model, and the rows written say their sums are the final ones.
   */
  async countStream(
    subject: CallSubject,
    agent: Pick<AgentLaunchRequest, 'runtime' | 'model' | 'effort'>,
    requests: PricedRequest[],
    final: boolean,
  ): Promise<void> {
    const attemptId = subject.run.activeAttempt;
    if (attemptId === null) return;
    const rows = await this.calls.rowsOfAttemptStep(attemptId, subject.step);
    const corrections = final
      ? finalCorrections(requests, rows)
      : uncountedUsage(
          requests,
          rows.flatMap((row) => (row.usage ? (JSON.parse(row.usage) as ModelUsage[]) : [])),
        ).map((usage) => ({ id: null, usage }));
    if (corrections.length === 0) {
      // Rows that already hold the final figures say so, though nothing is owed.
      if (final) {
        await this.calls.markUsageFinal(finalHolders(requests, rows));
      }
      return;
    }
    const open = [...rows].reverse().find((row) => row.kind === 'call' && row.stepStatId === 0);
    let fallback = open?.id;
    const written = new Set<number>();
    for (const { id, usage } of corrections) {
      const row = id ?? (fallback ??= await this.openOrphan(subject, agent));
      await this.calls.addRequest(row, usage, final ? null : undefined);
      written.add(row);
    }
    if (final) {
      await this.calls.markUsageFinal([...new Set([...written, ...finalHolders(requests, rows)])]);
    }
  }

  /** The row of a call whose process died before it wrote its own. It ends as failed, like every row a dead process left. */
  private async openOrphan(
    subject: CallSubject,
    agent: Pick<AgentLaunchRequest, 'runtime' | 'model' | 'effort'>,
  ): Promise<number> {
    const draft = this.draft({ ...subject, ...agent, prompt: '' }, await this.contexts.resolve(subject), {
      resumed: false,
    });
    const id = await this.calls.open(draft);
    await this.calls.finish(id, {
      endKind: 'failed',
      errorText: 'process died',
      finishedAt: draft.startedAt,
      durationMs: 0,
      responseText: '',
    });
    return id;
  }

  /** Sets the ties of the launch's rows from the value its result block held. */
  setTies(id: number, ties: Tie[]): Promise<void> {
    return this.calls.setTies(id, ties);
  }

  private draft(
    request: CallSubject & Pick<AgentLaunchRequest, 'runtime' | 'model' | 'effort' | 'prompt'>,
    context: CallContext,
    own: Partial<CallStart> & { resumed: boolean },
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
      requestText: request.prompt,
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

  private async spendBefore(
    context: CallContext,
    chatId: string | null,
    last: AgentCallRow | null,
  ): Promise<SpendBefore> {
    const turn = context.owner === 'turn';
    const [spentUsd, chatSpentUsd] = await Promise.all([
      turn ? this.turnSpend(context.key) : this.runSpend(context.key),
      chatId === null ? 0 : this.calls.spendOfChat(chatId),
    ]);
    const reported =
      last && last.reportedUsd !== null && last.reportedTokensIn !== null && last.reportedTokensOut !== null
        ? { usd: last.reportedUsd, tokensIn: last.reportedTokensIn, tokensOut: last.reportedTokensOut }
        : NO_USAGE;
    return { spentUsd, chatSpentUsd, prior: reported };
  }
}
