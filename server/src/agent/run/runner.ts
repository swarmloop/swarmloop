import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { RunRepository } from '../../history/runs/run.repository';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { LiveHub } from '../../live/live.hub';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { Clock } from '../../core/clock';
import { recordStepEvent } from '../../core/output/step-event-scope';
import type { AgentTools } from '../../integrations/agent-runtime/agent-runtime';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { SandboxService } from '../../sandbox/sandbox.service';
import type { AgentRunInput as BaseAgentRunInput } from './input';
import { stoppedFromOutside, type AgentRunResult } from './result';
export type { AgentRunResult } from './result';
import { NO_USAGE, type ChatUsage } from '../stream/since-recorded';
import { RunStop } from './stop';
import { StoredModels } from '../models/stored-models';
import { AgentLaunch } from '../launch/launch';
import { AgentLaunchEnv } from '../launch/env';
import { AgentLaunchPrep } from '../launch/prep';
import {
  backgroundKilledContinue,
  foldAttempt,
  relaunchPlan,
  resendAfterOrphans,
  chatMissingAnswer,
  dropMissingChat,
} from './session';

export { buildAgentArgs, reviewBriefMount, spillPrompt } from '../launch/args';
export { AGENT_CONTINUE } from './session';

export const AGENT_RUNNER = Symbol('AGENT_RUNNER');

export type AgentRunInput = BaseAgentRunInput & { tools: AgentTools };

/** What a chat holds before a launch: the session totals it last reported, and what it has cost so far. */
interface ChatSpend {
  prior: ChatUsage;
  usd: number;
}

const NO_CHAT_SPEND: ChatSpend = { prior: NO_USAGE, usd: 0 };

function chatSpendOf(input: AgentRunInput): ChatSpend {
  return { prior: input.prior ?? NO_USAGE, usd: input.chatSpentUsd ?? 0 };
}

/** A launch that reported no session totals leaves the chat with none: the next session total counts whole. */
function chatSpendAfter(chat: ChatSpend, attempt: AgentRunResult): ChatSpend {
  return { prior: attempt.reported ?? NO_USAGE, usd: chat.usd + attempt.usd };
}

/** Why the loop launches again in the same chat, in plain words. */
function relaunchReason(attempt: AgentRunResult, prompt: string | null, ending: string | undefined): string {
  if (attempt.killReason === 'loop') {
    return 'loop hint';
  }
  if (prompt === null) {
    return 'retry after a crash';
  }
  return prompt === backgroundKilledContinue(ending) ? 'orphaned background work' : 'continued';
}

/** A launch in the same chat is marked in the step's events; a launch with no chat starts a new one and is not. */
function recordRelaunch(reason: string, chatId: string | null): void {
  if (typeof chatId === 'string') {
    recordStepEvent({ kind: 'agent.relaunched', reason, chatId });
  }
}

@Injectable()
export class AgentProcessRunner {
  private readonly logger = new Logger(AgentProcessRunner.name);
  private readonly launchPrep: AgentLaunchPrep;
  private readonly launch: AgentLaunch;

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly runStop: RunStop,
    private readonly stored: StoredModels,
    @Optional() private readonly live?: LiveHub,
    @Optional() private readonly credentials?: PersonalCredentials,
    @Optional() private readonly runs?: RunRepository,
    @Optional() private readonly settings?: UserSettingRepository,
  ) {
    this.launchPrep = new AgentLaunchPrep(config, live);
    this.launch = new AgentLaunch(
      config,
      clock,
      sandbox,
      runStop,
      this.logger,
      this.launchPrep,
      new AgentLaunchEnv(clock),
      stored,
      live,
      credentials,
      runs,
      settings,
    );
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    try {
      const env = this.config.env;
      const runtime = runtimeFor(input.runtime);
      await this.sandbox.assertReady(input.runtime);
      let calls = 0;
      let tries = 0;
      let prompt = input.prompt;
      let chatId = input.resumeChatId;
      let resumed = chatId !== null;
      let chat = chatSpendOf(input);
      let merged: AgentRunResult | null = null;
      let endedEarlyUsed = false;
      let resent = false;
      let freshPrompt = input.freshPrompt;
      for (;;) {
        const attempt = await this.launch.once(
          {
            ...input,
            prompt,
            resumeChatId: chatId,
            prior: chat.prior,
            chatSpentUsd: chat.usd,
            agentCalls: input.agentCalls + calls,
          },
          runtime,
          resumed,
        );
        const folded = foldAttempt(merged, attempt);
        // The count is over the folded output, so every result this loop returns carries the whole call's edits.
        merged = { ...folded, shellEdits: runtime.countShellEdits(folded.output ?? '') };
        calls += attempt.calls;
        chat = chatSpendAfter(chat, attempt);
        if (attempt.limit) {
          // A limit is no attempt: relaunching into it only burns launches. The caller picks another agent or waits.
          return merged;
        }
        if (attempt.outage) {
          // The CLI already retried its API calls: relaunching only burns launches. The caller waits for the host.
          return merged;
        }
        if (this.endedFromOutside(attempt, input.runKey)) {
          // A launch ended by a signal from outside: relaunching into it only burns launches. The caller waits.
          return merged;
        }
        const budget = {
          halted: this.runStop.halted(input.runKey),
          attempts: tries,
          maxLaunches: env.MAX_LAUNCHES,
        };
        if (resendAfterOrphans({ attempt, resumed, resent, budget })) {
          resent = true;
          chatId = attempt.chatId ?? chatId;
          recordRelaunch('orphaned background work', chatId);
          prompt = backgroundKilledContinue(input.answerEnding);
          continue;
        }
        const fresh = chatMissingAnswer(attempt) ? await dropMissingChat(input, freshPrompt) : null;
        if (fresh !== null) {
          // The stored id points at nothing: one fresh chat with the full prompt, never a second try.
          freshPrompt = undefined;
          chatId = null;
          resumed = false;
          chat = NO_CHAT_SPEND;
          prompt = fresh;
          continue;
        }
        tries += 1;
        budget.attempts = tries;
        const relaunch = relaunchPlan({
          attempt,
          chatId,
          continuePrompt: input.continuePrompt,
          loopPrompt: attempt.killReason === 'loop' ? input.loop?.resumePrompt() : null,
          endedEarlyUsed,
          budget,
          ending: input.answerEnding,
        });
        if (!relaunch) {
          if (!merged) {
            throw new SwarmloopError('agent returned nothing');
          }
          return merged;
        }
        endedEarlyUsed ||= relaunch.prompt === backgroundKilledContinue(input.answerEnding);
        recordRelaunch(relaunchReason(attempt, relaunch.prompt, input.answerEnding), relaunch.chatId);
        chatId = relaunch.chatId;
        resumed = relaunch.resumed;
        chat = resumed ? chat : NO_CHAT_SPEND;
        prompt = relaunch.prompt ?? prompt;
      }
    } finally {
      this.dropLiveSpend(input);
    }
  }

  /** A launch a signal ended with no Stop behind it: the container was stopped from outside. */
  private endedFromOutside(attempt: AgentRunResult, runKey: string): boolean {
    return stoppedFromOutside(attempt) && !this.runStop.halted(runKey);
  }

  /** A launch shows its spend live until it ends. */
  private dropLiveSpend(input: AgentRunInput): void {
    this.live?.dropSpend(input.runKey, input.liveStep ?? input.step);
  }
}
