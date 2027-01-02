import { Injectable, Logger, Optional } from '@nestjs/common';
import { backlogTurn } from '../../../../agent-result/definitions/backlog-turn';
import type { BacklogTurnResult } from '../../../../agent-result/definitions/backlog-turn';
import type { AgentRunResult } from '../../../../agent/run/runner';
import { RunStop } from '../../../../agent/run/stop';
import { StepStopped } from '../../../../agent/run/step-stopped';
import { backlogPlanAgents, type Agent } from '../../../../config/agents/agents';
import { StoredModels } from '../../../../agent/models/stored-models';
import { AppConfig } from '../../../../config/env/env';
import type { StartBy } from '../../../../core/errors/pipeline-result';
import { LiveHub } from '../../../../live/live.hub';
import { SwarmloopError } from '../../../../core/errors/swarmloop-error';
import { AttachmentStore } from '../../../../history/files/attachment-store';
import { backlogMessageKey } from '../../../../history/backlog/message-key';
import { AgentCallRepository } from '../../../../history/agent-calls/agent-call.repository';
import { BacklogChatRepository } from '../../../../history/backlog/chat.repository';
import type { BacklogMessageRecord, BacklogRecord, BacklogTurnRecord } from '../../../../history/backlog/writers';
import { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import { root } from '../../../../history/files/run-paths';
import { UserSettingRepository } from '../../../../history/accounts/user-setting.repository';
import { ResultInvalid } from '../../../../steps/shared/questions/answer-errors';
import { isModelOutage } from '../../../../steps/shared/limits/model-host-unavailable';
import { AgentCallRecorder } from '../../../../steps/shared/agent-start/agent-call-recorder';
import { AgentDoor } from '../../../../steps/shared/agent-start/agent-door';
import type { LaunchOwner } from '../../../../steps/shared/agent-start/agent-launch-request';
import { agentFailure } from '../../../../steps/shared/agent-start/agent-result';
import { PlannerTurnActions } from '../actions';
import { plannerChatFor } from '../chat';
import { BacklogTurnPrompt } from './turn-prompt';
import { TurnBriefFiles } from './turn-brief-files';
import { ReadyMilestones } from './ready-milestones';
import { TurnTies } from './turn-ties';
import { turnView } from '../views';
import { TurnTakes } from './turn-takes';
import { waitOf } from './turn-wait';
import type { TurnOutcome } from './turn-wait';
import { BacklogTurnWorkspace } from './turn-workspace';

/** The step name of a planner turn's launch, for its chat, output file and agent role. */
export const TURN_STEP = 'backlog-plan';

/** The turn's duration with the time a launch took added. Its cost and tokens come from the log, not from the launch. */
function withDuration(
  row: BacklogTurnRecord,
  used: Pick<AgentRunResult, 'durationMs'>,
): Pick<BacklogTurnRecord, 'durationMs'> {
  return { durationMs: (row.durationMs ?? 0) + used.durationMs };
}

/**
 * The check of a turn's launch: the refusals of the rules go back to the planner once, in the follow-up. An answer that
 * keeps a refused action passes the next time, and the apply drops the action with a line in the chat.
 */
function nameRefusalsOnce(
  check: (value: BacklogTurnResult) => Promise<string[]>,
): (value: unknown) => Promise<string[]> {
  let named = false;
  return async (value) => {
    if (named) return [];
    const refusals = await check(value as BacklogTurnResult);
    named = refusals.length > 0;
    return refusals;
  };
}

/** The messages and events a turn holds. */
type Items = Awaited<ReturnType<BacklogChatRepository['itemsOfTurn']>>;

/** The items of `now` that `before` did not hold. */
function itemsAfter(now: Items, before: Items): Items {
  const known = {
    messages: new Set(before.messages.map((message) => message.id)),
    events: new Set(before.events.map((event) => event.id)),
  };
  return {
    messages: now.messages.filter((message) => !known.messages.has(message.id)),
    events: now.events.filter((event) => !known.events.has(event.id)),
  };
}

/** What one launch of a turn sends: the prompt of its chat, whether it continues that chat, the brief for a new chat, and the agent it runs on. */
interface TurnSend {
  prompt: string;
  resume: boolean;
  brief?: string;
  agent?: Agent;
}

/** The chat a turn's launches share: its key, the brief that starts it anew and the instructions every launch gets. */
interface TurnChat {
  chatKey: string;
  fresh: string;
  instructionsFor: (runtime: string) => string;
  /** The milestones the turn was told are ready, which its answer is judged against. */
  ready: ReadyMilestones;
}

/** The stop of a call the turn's own time limit killed, or null. */
function timeLimitStop(result: Pick<AgentRunResult, 'killReason'>, limitMs: number): SwarmloopError | null {
  if (result.killReason !== 'time') return null;
  return new SwarmloopError(`The planner stopped at its time limit of ${Math.round(limitMs / 60_000)} minutes.`);
}

/** Runs one planner turn: opens its read only worktrees, launches the planner, applies its result, and closes the worktrees. */
@Injectable()
export class BacklogTurnRunner {
  private readonly logger = new Logger(BacklogTurnRunner.name);

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly chat: BacklogChatRepository,
    private readonly settings: UserSettingRepository,
    private readonly workspace: BacklogTurnWorkspace,
    private readonly prompt: BacklogTurnPrompt,
    private readonly door: AgentDoor,
    private readonly recorder: AgentCallRecorder,
    private readonly actions: PlannerTurnActions,
    private readonly config: AppConfig,
    private readonly runStop: RunStop,
    private readonly attachments: AttachmentStore,
    private readonly calls: AgentCallRepository,
    private readonly ties: TurnTies,
    private readonly takes: TurnTakes,
    private readonly models: StoredModels,
    private readonly files: TurnBriefFiles,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /** A usage limit of every agent and a code host outage are not failures: the outcome says when to try again. */
  async run(backlogName: string, turnKey: string, by: StartBy): Promise<TurnOutcome> {
    // Cleared before the read: a halt that comes after the backlog's deletion mark is seen by the launch, or stops
    // the read, which then finds no backlog.
    this.runStop.clear(turnKey);
    const backlog = await this.backlogs.findBacklog(backlogName);
    if (backlog === null) throw new SwarmloopError(`no backlog ${backlogName}`);
    try {
      const space = await this.workspace.open(backlog, turnKey);
      const held = await this.chat.itemsOfTurn(turnKey);
      const ready = new ReadyMilestones();
      await this.copyFiles(backlog.id as number, turnKey, held.messages);
      await this.writeMilestoneMessages(backlog.id as number, ready.show(held.events));
      const saved = await this.settings.read(backlog.owner);
      const stored = saved?.agents ?? null;
      const agents = backlogPlanAgents(this.config.env, stored);
      const env = this.config.env;
      const planner = await plannerChatFor(
        {
          root: root(this.config),
          steps: this.door.agentSteps,
          share: env.BACKLOG_CHAT_CONTEXT_SHARE,
          models: this.models,
          calls: this.calls,
        },
        backlog.id as number,
        agents[0],
      );
      const built = await this.prompt.build(backlogName, turnKey, space.mounts, space.repositories, stored);
      await this.files.writeOldDecisions(backlog.id as number, built.oldDecisions);
      if (planner.reason !== null) this.logger.log(`turn ${turnKey}: new planner chat: ${planner.reason}`);
      const send = await this.sender(backlog, turnKey, by, space, agents, saved?.language, {
        chatKey: planner.chatKey,
        fresh: built.fresh,
        instructionsFor: built.instructionsFor,
        ready,
      });
      let answer = await send({ prompt: planner.resume ? built.prompt : built.fresh, resume: planner.resume });
      const added = await this.cameWhileWorking(backlog, turnKey, held, ready);
      if (added) {
        const followUp = await this.prompt.followUp(backlogName, turnKey, added);
        answer = await send({
          prompt: followUp,
          resume: true,
          brief: `${built.fresh}\n\n${followUp}`,
          agent: answer.agent,
        });
      }
      const turn = (await this.chat.findTurn(turnKey)) as BacklogTurnRecord;
      await this.chat.saveTurn({ ...turn, seenState: built.seen });
      await this.actions.apply(backlogName, turnKey, answer.value, ready);
      return { status: 'done' };
    } catch (error) {
      const wait = waitOf(error);
      if (wait) return wait;
      if (error instanceof StepStopped) throw new SwarmloopError(error.message);
      throw error;
    } finally {
      await this.workspace.close(turnKey).catch((error: unknown) => {
        this.logger.warn(
          `turn ${turnKey}: worktrees not removed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  /** Ends the log rows a dead process left open under the turn's key, keeping their cost, before the turn launches again. */
  closeLeftOpen(turnKey: string): Promise<void> {
    return this.recorder.closeLeftOpen({ turnKey });
  }

  /** What the turn took after its brief was written, once its take window is closed; null when nothing came. */
  private async cameWhileWorking(
    backlog: BacklogRecord,
    turnKey: string,
    held: Items,
    ready: ReadyMilestones,
  ): Promise<Items | null> {
    await this.takes.close(turnKey);
    const added = itemsAfter(await this.chat.itemsOfTurn(turnKey), held);
    if (added.messages.length + added.events.length === 0) return null;
    await this.copyFiles(backlog.id as number, turnKey, added.messages);
    await this.writeMilestoneMessages(backlog.id as number, ready.show(added.events));
    return added;
  }

  /** The person's messages of each milestone the turn is told is ready, into the files the planner reads; a failed write fails the turn, which keeps its events. */
  private async writeMilestoneMessages(backlogId: number, numbers: number[]): Promise<void> {
    for (const number of numbers) await this.files.writeMilestoneMessages(backlogId, number);
  }

  /** The files of the given messages, copied into the turn's own folder so the planner finds them read only. */
  private async copyFiles(backlogId: number, turnKey: string, messages: BacklogMessageRecord[]): Promise<void> {
    const names = new Set(messages.flatMap((message) => message.attachments.map((file) => file.name)));
    if (names.size > 0) await this.attachments.copy(backlogMessageKey(backlogId), turnKey, [...names]);
  }

  /** The turn's launches: each one is a call of the planner chat, on the agent given or the first of the role. */
  private async sender(
    backlog: BacklogRecord,
    turnKey: string,
    by: StartBy,
    space: Awaited<ReturnType<BacklogTurnWorkspace['open']>>,
    agents: Agent[],
    language: string | undefined,
    planner: TurnChat,
  ): Promise<(send: TurnSend) => Promise<{ value: BacklogTurnResult; agent: Agent }>> {
    const env = this.config.env;
    const dir = root(this.config);
    let row = (await this.chat.findTurn(turnKey)) as BacklogTurnRecord;
    const owner: LaunchOwner = {
      id: row.id as number,
      agentCalls: 0,
      spentUsd: row.usd ?? 0,
      activeAttempt: null,
      roleAgents: agents,
      recordLimit: async (visit) => {
        row = await this.chat.finishLaunch(row, withDuration(row, visit));
      },
      // What the turn's start waits for shows in the chat while the turn runs; none clears it.
      recordStartWait: async (wait) => {
        const reason = wait?.message ?? '';
        if (row.status !== 'running' || row.reason === reason) return;
        const stored = (await this.chat.findTurn(row.turnKey)) ?? row;
        row = await this.chat.saveTurn({ ...stored, reason });
        this.live?.backlog({ backlog: backlog.name, turn: turnView(row) });
      },
    };
    const record = async (used: AgentRunResult, ran: Agent) => {
      row = await this.chat.finishLaunch(row, {
        ...withDuration(row, used),
        runtime: ran.runtime,
        model: ran.model,
        effort: ran.effort ?? null,
      });
    };
    return async ({ prompt, resume, brief = planner.fresh, agent = agents[0] }) => {
      const { runtime, model, ...effort } = agent;
      try {
        const start = { backlogId: backlog.id as number, turnKey, by, brief: planner.fresh };
        const result = await this.door.turn(start, {
          root: dir,
          run: owner,
          login: backlog.owner,
          language,
          key: turnKey,
          chatKey: planner.chatKey,
          step: TURN_STEP,
          mode: 'plan',
          tools: 'plan',
          runtime,
          model,
          ...effort,
          timeLimitMs: env.BACKLOG_PLAN_TIMEOUT_MS,
          continuePrompt: null,
          resume,
          prompt,
          // A chat that is gone, or another agent, starts from the whole brief.
          freshPrompt: brief,
          brief,
          briefFor: () => brief,
          instructionsFor: planner.instructionsFor,
          workspace: space.workspace,
          mounts: space.mounts,
          failover: true,
          result: backlogTurn,
          check: nameRefusalsOnce((value) => this.actions.check(backlog.name, turnKey, value, planner.ready)),
          call: { ties: await this.ties.of(backlog.id as number, turnKey) },
        });
        const ran: Agent = result.agent ?? agent;
        await record(result, ran);
        const stopped = timeLimitStop(result, env.BACKLOG_PLAN_TIMEOUT_MS);
        if (stopped) throw stopped;
        const failure = agentFailure(result, TURN_STEP, 'plan');
        if (failure) throw new SwarmloopError(`The planner's agent did not finish: ${failure}.`);
        if (result.resultValue === undefined) throw new SwarmloopError('the planner gave no usable answer');
        return { value: result.resultValue as BacklogTurnResult, agent: ran };
      } catch (error) {
        const tried = error instanceof ResultInvalid || isModelOutage(error) ? error.result : undefined;
        if (tried) await record(tried, agent);
        throw error;
      }
    };
  }
}
