import { root } from '../history/files/run-paths';
import { resumableChat } from '../agent/run/session';
import type { RunEntity } from '../history/entities';
import { effortFields } from '../contract/steps/effort';
import type { SampleDraft } from '../history/visits/visit';
import type { WorkPeaks } from '../history/visits/work-peaks';
import type { AgentRunResult } from '../agent/run/runner';
import type { StepOptions } from '../core/errors/pipeline-result';
import type { OpenedStep } from '../steps/step-run';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import type { RuntimeName } from '../integrations/agent-runtime/runtime-name';
import type { StepName } from '../contract/steps/steps';
import type { AppConfig } from '../config/env/env';
import type { DocumentRepository } from '../history/documents/document.repository';
import type { RunSettings, SettingsView } from '../history/accounts/run-settings';
import type { AgentProfile } from './contract/step-contract';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { agentFailure, combineAgentResults, refusedWrite } from './shared/agent-start/agent-result';
import type { AgentDoor } from './shared/agent-start/agent-door';
import { isModelOutage } from './shared/limits/model-host-unavailable';
import { INSTRUCTIONS } from './contract/artifacts';
import { ResultInvalid } from './shared/questions/answer-errors';
import type { StarterBriefing } from './shared/starters/starter-briefing';
import type { ModelStepContext } from './model-step-context';
import type { LaunchResult } from './shared/visits/result-exchange';

/** Per-run state of one model step. It lives in one run call, not on the service, which is a singleton. */
export interface ModelRun {
  key: string;
  opened: OpenedStep;
  options: StepOptions;
  profile: AgentProfile;
  /** The agent the person's settings named when `profile` was last resolved from them. */
  asked: AgentProfile;
  /** The runtime the step's lookups and projects were prepared for. */
  preparedFor: RuntimeName;
  /** The whole brief of the visit for a runtime, from the latest launch that carried one. */
  whole?: (runtime: RuntimeName) => string;
  /** The starter state of a part, as the latest launch that was briefed told it: a follow-up in a new chat needs it too. */
  starter?: string;
  /** The person's settings and the run as a launch sees them, from the latest read. */
  view: SettingsView<RunEntity>;
  /** The read of `view` has served a launch: the next launch reads again. */
  served: boolean;
  auto?: boolean;
  /** The errors of the answer the step's last visit failed on, told to the agent on the first launch. */
  answerErrors?: string[];
  workspace: string;
  /** The rows of the call log that the visit's launches wrote, in order. */
  callIds: number[];
  agentResult: AgentRunResult | null;
  launched: AgentRunResult[];
  /** Samples of containers the step started besides the agent's, such as a project setup. */
  samples: SampleDraft[];
  /** The peaks of those containers by their kept keys. */
  peaks: WorkPeaks;
  /** The last refused write in any launch. Plan and ask keep going past it, so a parse error can name it. */
  refusal: string | null;
  /** The error launch threw for a kill or a bad exit. Its message already names the cause, so no refusal is added. */
  launchError: SwarmloopError | null;
}

type LaunchInput = Parameters<ModelStepContext['launch']>[0];

/** What a step needs to launch its agent. */
interface StepLaunchParts {
  name: StepName;
  config: AppConfig;
  documents: DocumentRepository;
  door: AgentDoor;
  briefing: StarterBriefing;
  runSettings: RunSettings;
  /** The step's agent for a run as a launch sees it. */
  profileOf: (run: RunEntity) => AgentProfile;
}

const sameAgent = (a: AgentProfile, b: AgentProfile): boolean =>
  a.runtime === b.runtime && a.model === b.model && a.effort === b.effort;

/** Launches a model step's agent: reads the person's settings for each launch, then goes through the door. */
export class StepLaunch {
  constructor(private readonly parts: StepLaunchParts) {}

  /**
   * The agent and settings of this launch. The first launch uses the read the step made before it; each later one
   * reads again, so a change in Settings holds from the next launch. The step moves to the new agent only when the
   * settings name another one than it last asked for, so an agent that took over after a limit stays.
   * Returns whether the runtime changed.
   */
  private async refresh(run: ModelRun): Promise<boolean> {
    const reread = run.served;
    run.served = true;
    if (!reread) return false;
    run.view = await this.parts.runSettings.of(run.opened.run);
    const resolved = this.parts.profileOf(run.view.run);
    if (sameAgent(resolved, run.asked)) return false;
    const moved = resolved.runtime !== run.profile.runtime;
    run.profile = resolved;
    run.asked = resolved;
    return moved;
  }

  /** What a subtask's launch is told of its starter: the delta for a chat that goes on, the whole state for a new one. */
  private async briefed(run: ModelRun, launch: LaunchInput): Promise<Awaited<ReturnType<StarterBriefing['prepare']>>> {
    if (!launch.briefing) return null;
    const { door, config, name, briefing } = this.parts;
    const chat =
      launch.resume === false
        ? null
        : await resumableChat(door.agentSteps, root(config), run.key, name, run.profile.runtime);
    return briefing.prepare(run.opened.run, name, chat?.chatId ?? null, launch.briefing);
  }

  /**
   * Keeps the visit's whole brief and starter state from the launch that had them. A follow-up has no brief of its
   * own, so it gets them before its text; a launch with a brief of its own returns null.
   */
  private followUpBrief(
    run: ModelRun,
    launch: LaunchInput,
    starter: string | undefined,
    withInstructions: (text: string) => string,
  ): string | null {
    if (launch.briefFor || launch.freshPrompt !== undefined) {
      run.whole = (runtime) => launch.briefFor?.(runtime) ?? launch.freshPrompt ?? launch.prompt;
    }
    if (starter !== undefined) run.starter = starter;
    const followUp = run.whole && !launch.briefFor && launch.freshPrompt === undefined;
    if (!followUp) return null;
    const whole = run.whole?.(run.profile.runtime) ?? '';
    return `${withInstructions(`${whole}${starter ?? run.starter ?? ''}`)}\n\n${launch.prompt}`;
  }

  /** The prompts of one launch: the follow-up, or the whole brief for a chat that is new to its runtime. */
  private async promptsOf(run: ModelRun, launch: LaunchInput, moved: boolean) {
    const { name, documents } = this.parts;
    const instructions = launch.resume === false ? null : await documents.latestBody(run.key, INSTRUCTIONS.of(name));
    const briefed = await this.briefed(run, launch);
    const withInstructions = (text: string): string =>
      instructions?.trim() ? `${text}\n\nLatest user instructions:\n${instructions}` : text;
    const fullPrompt = (text: string): string => withInstructions(`${text}${briefed?.full ?? ''}`);
    const brief = fullPrompt(launch.freshPrompt ?? launch.prompt);
    const briefFor =
      launch.briefFor && ((runtime: RuntimeName) => fullPrompt(launch.briefFor?.(runtime) ?? launch.prompt));
    const wholeNow = this.followUpBrief(run, launch, briefed?.full, withInstructions);
    // A new runtime has no chat of this step, so its first prompt is the whole brief, as after a move on a limit.
    const prompt = moved
      ? (wholeNow ?? briefFor?.(run.profile.runtime) ?? brief)
      : withInstructions(`${launch.prompt}${briefed?.told ?? ''}`);
    const freshPrompt = launch.freshPrompt === undefined ? undefined : fullPrompt(launch.freshPrompt);
    return { briefed, prompt, freshPrompt, brief, briefFor };
  }

  async launch(run: ModelRun, launch: LaunchInput): Promise<LaunchResult> {
    const { name, config, door } = this.parts;
    const moved = await this.refresh(run);
    const { briefed, prompt, freshPrompt, brief, briefFor } = await this.promptsOf(run, launch, moved);
    // The project a step built is for the runtime it prepared; any other runtime mounts its own CLI.
    const project =
      run.profile.runtime !== run.preparedFor && launch.projectFor
        ? await launch.projectFor(run.profile.runtime)
        : launch.project;
    // Only the first launch of the visit is told: later launches of the step are other chats.
    const answerErrors = run.answerErrors;
    run.answerErrors = undefined;
    const result = await door
      .inVisit(
        { opened: run.opened, step: name, options: run.options },
        {
          root: root(config),
          run: run.view.run,
          language: run.view.language,
          key: run.key,
          step: launch.label ? `${name}-${launch.label}` : name,
          liveStep: name,
          mode: run.profile.mode,
          tools: run.profile.tools,
          runtime: run.profile.runtime,
          model: run.profile.model,
          ...effortFields(run.profile),
          helpers: run.profile.helpers,
          timeLimitMs: run.profile.timeLimitMs,
          auto: run.auto,
          prompt,
          workspace: run.workspace,
          mounts: launch.mounts,
          allowHosts: launch.allowHosts,
          manifestHosts: launch.manifestHosts,
          resume: launch.resume,
          continuePrompt: launch.continuePrompt,
          freshPrompt,
          failover: true,
          brief,
          briefFor,
          instructionsFor: launch.instructionsFor,
          result: launch.result,
          check: launch.check,
          call: launch.call,
          answerErrors,
          project,
          projectFor: launch.projectFor,
          heldStart: launch.heldStart,
        },
      )
      .catch((error: unknown) => {
        if (error instanceof ResultInvalid) run.refusal = refusedWrite(error.output) ?? run.refusal;
        if (isModelOutage(error)) {
          run.callIds.push(...(error.result.callIds ?? []));
          run.launched.push(error.result);
          run.agentResult = combineAgentResults(run.launched);
        }
        throw error;
      });
    await this.settle(run, result, briefed);
    return result;
  }

  /** Takes a finished launch into the visit: the agent that took over, its rows and its failure, if it failed. */
  private async settle(
    run: ModelRun,
    result: LaunchResult,
    briefed: Awaited<ReturnType<StepLaunch['briefed']>>,
  ): Promise<void> {
    const { name, briefing } = this.parts;
    if (result.agent) {
      // The step goes on with the agent that took over, and its visit records that agent.
      const { effort: _effort, effortNote: _effortNote, ...profile } = run.profile;
      run.profile = { ...profile, ...result.agent };
    }
    run.callIds.push(...(result.callIds ?? []));
    run.launched.push(result);
    if (briefed && result.chatId) await briefing.remember(run.opened.run, result.chatId, briefed);
    run.agentResult = combineAgentResults(run.launched);
    run.refusal = refusedWrite(result.output) ?? run.refusal;
    const failed = agentFailure(result, name, run.profile.mode);
    if (failed) {
      run.launchError = new SwarmloopError(
        failed,
        result.killReason === 'loop' ? { code: ERROR_CODES.AGENT_LOOPING, category: 'model' } : undefined,
      );
      throw run.launchError;
    }
    if (result.backgroundKilled) {
      run.launchError = new SwarmloopError(
        `${name} failed: the agent ended its turn with background work still running`,
        { code: ERROR_CODES.AGENT_ENDED_EARLY, category: 'model' },
      );
      throw run.launchError;
    }
  }
}
