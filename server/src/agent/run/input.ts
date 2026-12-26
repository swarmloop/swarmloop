import type { PricedRequest } from '../stream/request-usage';
import type { ChatUsage } from '../stream/since-recorded';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { SessionState } from '../limits/limits';
import type { Effort } from '../../contract/steps/effort';
import type { AgentHelper } from '../../integrations/agent-runtime/agent-runtime';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { ManifestHosts, ProjectLaunch } from '../../sandbox/launch/launch';
import type { WorkNeed } from '../../sandbox/limits/work-room';

/**
 * Where a launch keeps its chat and the count of its step's launches. The launcher builds it from the step's row; the
 * agent layer only calls it. `save` keeps the runtime of the launch with the session.
 */
export interface SessionSlot {
  read(): Promise<SessionState | null>;
  save(state: SessionState): Promise<void>;
  drop(): Promise<void>;
  countLaunch(step: string): Promise<void>;
}

export interface AgentRunInput {
  prompt: string;
  workspace: string;
  sessionFile: SessionSlot;
  runtime: RuntimeName;
  model: string;
  /** How hard the agent works. Without it the runtime runs at its own default. */
  effort?: Effort;
  /** A read-only helper on another model of the same runtime, inside this launch. */
  helper?: AgentHelper;
  agentCalls: number;
  spentUsd: number;
  resumeChatId: string | null;
  runKey: string;
  /** The key of the chat this launch continues when it is not its own key. Only the chat's files use it. */
  chatKey?: string;
  /**
   * The keys of the epics above the run, the nearest first; their attachments and images are mounted read-only beside
   * the run's own. Empty or unset for a run that is not a part.
   */
  epicKeys?: string[];
  /** The login whose credential the launch uses. Without it the run's starter is looked up. */
  login?: string | null;
  step: string;
  attemptId: string;
  liveStep?: string;
  mounts: SandboxMount[];
  allowHosts?: string[];
  manifestHosts?: ManifestHosts;
  mode?: string;
  timeLimitMs?: number;
  auto?: boolean;
  /** The chat's previous reported session totals. A session total is taken against them. */
  prior?: ChatUsage;
  /**
   * Prompt for another launch after a time or idle kill.
   * Null leaves that kill as the result. Omitted uses the shared default.
   */
  continuePrompt?: string | null;
  /** The full prompt for a fresh chat, when `prompt` is a follow-up that only a resumed chat can use. */
  freshPrompt?: string;
  /** The agent's instructions: the language line, the role's skill and the project's rules. Every launch of the run has them, a continue or a fresh restart included. */
  instructions?: string;
  /** The line that closes every message the runner sends into the chat itself (continue, loop hint, background restart). */
  answerEnding?: string;
  /** The definition this prompt teaches the chat, persisted with its session metadata. */
  resultName?: string;
  /** Tells whether an answer holds what the step needs. Without it an answer is never treated as ended early. */
  answered?: (text: string) => boolean;
  /**
   * A watch on the agent's repeated commands. A pending `hint` or `end` kills the launch with reason `loop`.
   * `resumePrompt` takes a pending hint and returns the message for the same chat, or null when the stop is an end.
   */
  loop?: { pending(): 'hint' | 'end' | null; resumePrompt(): string | null };
  /** Called with each chunk of the agent's output as it arrives. */
  onOutput?: (chunk: string) => void;
  /**
   * Called when what the agent start waits for changes before its first output: it waits for the pause or a place, and
   * once more when the spawn is over. The launch awaits each call.
   */
  onStartWait?: () => Promise<void>;
  /** The start takes no agent place: the launcher sets it for a planner call; the server pause still holds it. */
  withoutPlace?: boolean;
  /** What the start needs of the machine, from the kept need of the agent's key. Without it the start needs nothing. */
  need?: WorkNeed;
  /** The id of the start the launch joins when its step already holds one (the agent with its services); it is not counted twice. */
  heldStart?: string;
  /** `onLaunchEnd` runs when a launch ends, whatever the reason. */
  onLaunchEnd?: () => void;
  /** Called with each model request as it streams, priced at the launch's table. A repeated message id comes again with its latest usage. `launch` names the process of the call that streamed it. */
  onRequest?: (request: PricedRequest, launch?: string) => void;
  /**
   * Called when the CLI reports its final usage for the launch, with the summed final usage of each model. It replaces
   * what that launch's requests counted for those models; `launch` names the process, as for `onRequest`.
   */
  onFinal?: (finals: PricedRequest[], launch?: string) => void;
  /** Run in the project image with the CLI mounted into it, instead of the agent image. */
  project?: ProjectLaunch;
}
