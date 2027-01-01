import { Inject, Injectable, Optional } from '@nestjs/common';
import { effortFields } from '../../../contract/steps/effort';
import { AppConfig } from '../../../config/env/env';
import { redact } from '../../../config/env/redact';
import { AGENT_RUNNER } from '../../../agent/run/runner';
import { chatStateRemoved, sessionOf, sessionSlot } from '../../../agent/run/session';
import { LoopDetector } from '../../../agent/limits/loop-detector';
import type { AgentProcessRunner, AgentRunInput as RunnerInput, AgentRunResult } from '../../../agent/run/runner';
import { RunStop } from '../../../agent/run/stop';
import { AgentWorkFeed } from '../../../contract/readable-log/work-feed';
import type { AgentWork } from '../../../contract/readable-log/work-feed';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { bindToStepScope, recordStepEvent, withScopeStep } from '../../../core/output/step-event-scope';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { RunRepository } from '../../../history/runs/run.repository';
import { epicsAbove } from '../../../history/runs/subtasks/epics-above';
import { sessionHome } from '../../../history/accounts/session-group';
import type { WorkKey } from '../../../history/stats/kept-needs';
import { KeptNeedsRepository } from '../../../history/stats/kept-needs.repository';
import { StepStatuses } from '../../../history/step-status';
import type { WorkNeed } from '../../../sandbox/limits/work-room';
import { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import type { OpenScope } from '../../../history/agent-calls/agent-call';
import { AgentCallRecorder } from './agent-call-recorder';
import type { CallLink } from './agent-call-recorder';
import type { OpenCall } from './open-call';
import { ResultInvalid } from '../questions/answer-errors';
import { assertNotStopped } from '../../../agent/run/step-stopped';
import { agentLanguageRule } from '../prompts/skill-prompt';
import { helperInput } from './agent-environment';
import { LaunchLanguage } from '../prompts/launch-language';
import type { EpicFiles } from '../prompts/attachments-section';
import { launchInstructions, launchPrompts } from '../prompts/launch-text';
import { plannerCall } from './call-context';
import { StartWaits } from './start-waits';
import { LimitFailover } from '../limits/limit-failover';
import { ModelHostUnavailable } from '../limits/model-host-unavailable';
import { AgentStoppedFromOutside } from '../visits/stopped-from-outside';
import { stoppedFromOutside } from '../../../agent/run/result';
import type { SessionSlot } from '../../../agent/run/input';
import type { AgentLaunchRequest } from './agent-launch-request';
import { loopWatch, recordStart, recordWork } from './launch-work';
import { answerIsReadable, exchangeResult, resultFollowUpRequest, withAnswerErrors } from '../visits/result-exchange';
import type { LaunchResult } from '../visits/result-exchange';
import { readResult } from '../../../agent-result/read-result';
import { RESULT_AS_BEFORE } from '../../../agent-result/result-prompt';

/** What names an agent's kept need: the run's projects as stored, the agent kind, and the step the agent works for. */
function agentKey(request: Pick<AgentLaunchRequest, 'run' | 'step' | 'liveStep'>): WorkKey {
  return { repository: request.run.projects ?? '', kind: 'agent', name: request.liveStep ?? request.step };
}

/** What runOnce has made by the time it builds the runner's input. */
interface LaunchOwn {
  sessionFile: SessionSlot;
  chatId: string | null;
  call: OpenCall | undefined;
  loop: ReturnType<typeof loopWatch> | undefined;
  ending: string | undefined;
  feed: AgentWorkFeed;
  work: (item: AgentWork) => void;
  /** The files of the epics above the run, the nearest first. */
  epics: EpicFiles[];
  /** The language rule the instructions start with, for the person the launch is for. */
  language: string;
  /** The role's instructions for the runtime of this launch, rendered once for the log row and the runner. */
  instructions: string | undefined;
  /** What the agent's start needs of the machine, from its kept need. */
  need: WorkNeed | undefined;
}

/** Starts one agent process for a step: the session slot, the prompt prefix, and the run's spend counters. */
@Injectable()
export class AgentLauncher {
  constructor(
    @Inject(AGENT_RUNNER) private readonly agent: AgentProcessRunner,
    private readonly runStop: RunStop,
    private readonly agentSteps: AgentStepRepository,
    @Optional() private readonly failover?: LimitFailover,
    @Optional() private readonly config?: AppConfig,
    @Optional() private readonly files?: AttachmentStore,
    @Optional() private readonly calls?: AgentCallRecorder,
    @Optional() private readonly startWaits?: StartWaits,
    @Optional() private readonly runs?: RunRepository,
    @Optional() private readonly launchLanguage?: LaunchLanguage,
    @Optional() private readonly keptNeeds?: KeptNeedsRepository,
    @Optional() private readonly statuses?: StepStatuses,
  ) {}

  /**
   * Launches the agent. A launch that may fail over starts on an agent whose runtime is not cooling down and moves to
   * the next agent of its role on a provider limit. The result names the agent when it is not the one asked for.
   */
  async launch(asked: AgentLaunchRequest): Promise<LaunchResult> {
    // A reviewer's events are stored under its own step, not under the code review's.
    return withScopeStep(asked.step, () => this.launchWithFailover(asked));
  }

  private async launchWithFailover(asked: AgentLaunchRequest): Promise<LaunchResult> {
    const request = withAnswerErrors(asked);
    const failover = request.failover ? this.failover : undefined;
    if (!failover) {
      return (await this.launchOn(request)).result;
    }
    let current = await this.moved(request, await failover.start(request));
    let chain: number[] = [];
    let replaces: number | undefined;
    for (;;) {
      const launched = await this.launchOn(current, replaces);
      const result = { ...launched.result, callIds: [...chain, ...(launched.result.callIds ?? [])] };
      if (!result.limit) {
        return current.runtime === request.runtime &&
          current.model === request.model &&
          current.effort === request.effort
          ? result
          : {
              ...result,
              agent: {
                runtime: current.runtime,
                model: current.model,
                ...effortFields(current),
                ...(current.helpers ? { helpers: current.helpers } : {}),
              },
            };
      }
      chain = result.callIds;
      replaces = launched.main;
      current = await this.moved(current, await failover.limited(current, result));
    }
  }

  /** Reads the kept needs of agents that start together in one query, so each of their launches finds its key held. */
  async keepNeeds(starts: Pick<AgentLaunchRequest, 'run' | 'step' | 'liveStep'>[]): Promise<void> {
    await this.keptNeeds?.load(starts.map(agentKey));
  }

  /** Writes the row of a start the door refused, with its reason. */
  async refused(request: AgentLaunchRequest, reason: string): Promise<void> {
    await this.calls?.refused(request, reason);
  }

  /** Ends the rows a dead process left open in the scope, keeping their streamed cost. The caller settles the dead work; nothing runs on boot. */
  async closeLeftOpen(scope: OpenScope): Promise<void> {
    await this.calls?.closeLeftOpen(scope);
  }

  /** A launch on another runtime mounts the CLI of that runtime into the project image. */
  private async moved(from: AgentLaunchRequest, to: AgentLaunchRequest): Promise<AgentLaunchRequest> {
    return from.runtime === to.runtime || !to.projectFor ? to : { ...to, project: await to.projectFor(to.runtime) };
  }

  /** One launch with its follow-ups. `main` is the row of its last call, which a failover after a limit replaces. */
  private async launchOn(
    request: AgentLaunchRequest,
    replacesId?: number,
  ): Promise<{ result: LaunchResult; main?: number }> {
    const callIds: number[] = [];
    /** The launch's own rows, its first call and each follow-up; the helpers' rows are not. */
    const own: number[] = [];
    let main: number | undefined;
    const run = async (call: AgentLaunchRequest, link: CallLink): Promise<AgentRunResult> => {
      const ran = await this.runOnce(call, link);
      callIds.push(...ran.ids);
      main = ran.ids[0];
      if (main !== undefined) own.push(main);
      return ran.result;
    };
    const result = await run(request, { replacesId });
    if (result.outage) {
      throw new ModelHostUnavailable(result.outage, Object.assign({}, result, { callIds }));
    }
    this.assertNotStoppedFromOutside(request, result, callIds);
    if (request.result && answerIsReadable(request, result)) {
      const exchange = await exchangeResult(request, result, (followUp) =>
        run(resultFollowUpRequest(request, followUp), { followUp: true }),
      ).catch((error: unknown) => {
        // The reviewers that store a refused answer's visit link its rows by this.
        if (error instanceof ResultInvalid && error.result) Object.assign(error.result, { callIds });
        throw error;
      });
      if (exchange.result.outage) {
        throw new ModelHostUnavailable(exchange.result.outage, Object.assign({}, exchange.result, { callIds }));
      }
      this.assertNotStoppedFromOutside(request, exchange.result, callIds);
      if (request.call?.ties) {
        // The valid result adds the ties its actions name to the ones written when each row opened.
        const ties = await request.call.ties(exchange.value);
        for (const id of own) await this.calls?.setTies(id, ties);
      }
      return { result: { ...exchange.result, resultValue: exchange.value, callIds }, main };
    }
    return { result: { ...result, callIds }, main };
  }

  /** A launch a stopping signal ended, which no kill of ours explains, is a wait. A person's Stop that ended the agent the same way stays a stop. */
  private assertNotStoppedFromOutside(request: AgentLaunchRequest, result: AgentRunResult, callIds: number[]): void {
    if (result.signal && stoppedFromOutside(result) && !this.runStop.halted(request.key)) {
      throw new AgentStoppedFromOutside(result.signal, Object.assign({}, result, { callIds }));
    }
  }

  private async runOnce(
    request: AgentLaunchRequest,
    link: CallLink,
  ): Promise<{ result: AgentRunResult; ids: number[] }> {
    assertNotStopped(this.runStop, request.key);
    const session = sessionStepOf(request);
    const chat = request.chatKey ?? request.key;
    const home = sessionHome(session);
    const sessionFile = sessionSlot(this.agentSteps, {
      runKey: request.key,
      chatKey: chat,
      home,
      runtime: request.runtime,
    });
    const row = await this.agentSteps.session(chat, home);
    const stored = sessionOf(row, request.runtime);
    const removed = chatStateRemoved(request.root, chat, session, stored);
    const chatId = request.resume === false || removed ? null : (stored?.chatId ?? null);
    const launch = {
      runtime: request.runtime,
      model: request.model,
      tools: request.tools,
      chatId,
      resumed: chatId !== null,
    };
    await recordStart(request, launch, row !== null, removed, this.statuses);
    const instructions = request.instructionsFor?.(request.runtime);
    const call = await this.calls?.begin(request, { chatId, instructions, ...link });
    const feed = new AgentWorkFeed(
      [request.workspace, ...request.mounts.map((mount) => mount.containerPath)],
      runtimeFor(request.runtime).logEvent,
      () => performance.now(),
    );
    const ending = request.result ? RESULT_AS_BEFORE : undefined;
    const loop = this.config ? loopWatch(new LoopDetector(this.config.env.LOOP_REPEAT), ending) : undefined;
    const work = (item: AgentWork): void => {
      const safe = item.kind === 'tool' && item.errorLine ? { ...item, errorLine: redact(item.errorLine) } : item;
      recordWork(safe);
      loop?.note(safe);
    };
    let result: AgentRunResult;
    try {
      const epics = await this.epicFiles(request);
      const language = (await this.launchLanguage?.ruleFor(request)) ?? agentLanguageRule();
      const need = await this.agentNeed(request);
      const input = this.agentInput(request, {
        sessionFile,
        chatId,
        call,
        loop,
        ending,
        feed,
        work,
        epics,
        language,
        instructions,
        need,
      });
      result = await this.ran(request, input, call);
    } catch (error) {
      // A launch that ends before its spawn (an error or a stop) ends its start wait here, through the writer the spawn tells.
      await this.startWaits?.changed(request.key);
      throw error;
    }
    feed.finish().forEach(work);
    recordStepEvent({
      kind: 'agent.finished',
      ...launch,
      chatId: result.chatId,
      resumed: result.resumed,
      killReason: result.killReason,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      usd: result.usd,
    });
    request.run.agentCalls += result.calls;
    return { result, ids: call?.ids ?? [] };
  }

  /**
   * What the agent's start needs of the machine: the kept need of its key, which is the step's name for the run's projects.
   * The first launch of a key loads it by one query; a key already held (a follow-up, a relaunch, a failover, a step with
   * services) sends none.
   */
  private async agentNeed(request: AgentLaunchRequest): Promise<WorkNeed | undefined> {
    if (!this.keptNeeds) {
      return undefined;
    }
    const key = agentKey(request);
    await this.keptNeeds.load([key]);
    return this.keptNeeds.need(key, request.tools === 'write');
  }

  /** The files of the epics above the run's owner, the nearest first. An owner with no parent (a run that is not a part) has none. */
  private async epicFiles(request: AgentLaunchRequest): Promise<EpicFiles[]> {
    if (!this.runs || typeof request.run.parentRunId !== 'number') {
      return [];
    }
    const epics = await epicsAbove(this.runs, request.run);
    return epics.map((epic) => ({
      key: epic.key,
      names: this.files?.names(epic.key) ?? [],
      images: this.files?.hasImages(epic.key) ?? false,
    }));
  }

  /** What the runner is given for one launch of the request: its prompt, its chat, and the spend counters of its owner. */
  private agentInput(request: AgentLaunchRequest, own: LaunchOwn): RunnerInput {
    const { sessionFile, chatId, call, loop, ending, feed, work, epics, language, instructions, need } = own;
    const names = this.files?.names(request.key) ?? [];
    const startWaits = this.startWaits;
    startWaits?.register(request.key, request.run.recordStartWait);
    return {
      loop,
      onOutput: bindToStepScope((chunk) => feed.push(chunk).forEach(work)),
      // A launch killed mid-tool leaves a block open that would hold back every later launch's events.
      onLaunchEnd: bindToStepScope(() => feed.finish().forEach(work)),
      onStartWait: startWaits ? () => startWaits.changed(request.key) : undefined,
      ...launchPrompts(request, names, epics, this.files?.hasCheckFiles(request.key) ?? false),
      instructions: launchInstructions(language, instructions),
      workspace: request.workspace,
      sessionFile,
      runtime: request.runtime,
      model: request.model,
      ...(request.effort ? { effort: request.effort } : {}),
      ...helperInput(request),
      agentCalls: request.run.agentCalls,
      spentUsd: call?.before.spentUsd ?? request.run.spentUsd,
      resumeChatId: chatId,
      prior: call?.before.prior ?? NO_USAGE,
      onRequest: call?.onRequest,
      onFinal: call?.onFinal,
      runKey: request.key,
      chatKey: request.chatKey,
      epicKeys: epics.map((epic) => epic.key),
      login: request.login,
      step: request.step,
      attemptId: request.run.activeAttempt ?? '',
      liveStep: request.liveStep,
      mounts: request.mounts,
      allowHosts: request.allowHosts,
      manifestHosts: request.manifestHosts,
      mode: request.mode,
      tools: request.tools,
      timeLimitMs: request.timeLimitMs,
      auto: request.auto,
      continuePrompt: request.continuePrompt,
      answerEnding: ending,
      resultName: request.result?.name,
      answered: this.answered(request),
      project: request.project,
      withoutPlace: plannerCall(request) || request.heldStart !== undefined,
      need,
      heldStart: request.heldStart,
    };
  }

  /** Runs the agent. The call's row ends on every path: with the result, or with the error that cut the launch short. */
  private async ran(
    request: AgentLaunchRequest,
    input: RunnerInput,
    call: OpenCall | undefined,
  ): Promise<AgentRunResult> {
    let result: AgentRunResult;
    try {
      result = await this.agent.run(input);
    } catch (error) {
      await call?.finish({ error }, false);
      throw error;
    }
    await call?.finish({ result }, this.runStop.halted(request.key));
    return result;
  }

  /** The answer is complete when its result block is valid. */
  private answered(request: AgentLaunchRequest): ((text: string) => boolean) | undefined {
    const definition = request.result;
    return definition && ((text) => readResult(definition, text).ok);
  }
}

/** The step whose session a launch reads and writes: its own step's, unless a one-off chat names another. */
function sessionStepOf(request: AgentLaunchRequest): string {
  return request.session ?? request.step;
}
