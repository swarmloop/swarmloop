import type { Connection } from '../connection';
import type { Effort } from '../../contract/steps/effort';
import type { Clock } from '../../core/clock';
import type { LogEventReader } from '../../contract/readable-log/events';
import type { LimitHit, LimitInput } from './runtime-limit';
import type { ModelHostOutage } from './runtime-outage';
import type { RuntimeName } from './runtime-name';
import type { StreamPiece } from './runtime-stream';
import type { FinalUsage } from './runtime-usage';

export type { RuntimeName };

/** The credential values by env name. A name that is not there reads as ''. */
export type RuntimeKeys = Readonly<Record<string, string>>;

/**
 * `none` leaves a step no tool: it only answers; `read` leaves a step the tools that read; `plan` leaves those plus skills;
 * `write` leaves it every tool but the ones no print-mode turn can use.
 */
export type AgentTools = 'none' | 'read' | 'plan' | 'write';

/** A read-only helper on another model of the same runtime, inside the same launch. */
export interface AgentHelper {
  model: string;
  effort?: Effort;
  /** The helper's instructions: its own skill, which the launching side reads and the adapter hands to the helper unchanged. */
  prompt: string;
}

export interface AgentPrintInput {
  model: string;
  prompt: string;
  mounts: readonly { containerPath: string }[];
  resumeChatId: string | null;
  mode?: string;
  tools: AgentTools;
  helper?: AgentHelper;
  /** The file in the brief folder that holds the agent's instructions, when its runtime takes them as a file. */
  instructionsFile?: string;
}

/** A file a launch needs in the CLI home, relative to the state directory. */
export interface HomeFile {
  path: string;
  content: string;
  mode: number;
}

/** What the container gets when the egress proxy holds the key: a placeholder, and how the proxy sends the real one. */
export interface EgressCredential {
  env: { name: string; value: string }[];
  /** Arguments that go right after the CLI name, such as a base URL the CLI reads only from its flags. */
  args?: string[];
  /** The model API the proxy calls with the real key. Absent when the key has to stay in the container. */
  api?: { upstream: string; header: string; value: string };
}

/** The parts of a launch a level can change: the model id, the CLI arguments and the env names to clear. */
export interface EffortLaunch {
  model: string;
  args: string[];
  unsetEnv: string[];
}

export interface AgentRuntime {
  readonly name: RuntimeName;
  /** How a person connects this runtime on the Connections page. Absent for a runtime with no connection. */
  readonly connection?: Connection;
  readonly command: 'agent' | 'claude' | 'codex';
  /** The image component this CLI runs in. Where the image comes from is the resolver's business. */
  readonly component: `agent-${RuntimeName}`;
  readonly apiHosts: readonly string[];
  readonly credentialNames: readonly string[];
  /** The runtime's name in a person's words. */
  readonly displayName: string;
  /** True when the plan mode of this CLI has a tool that takes the checklist. */
  readonly planModeHasPlanTool: boolean;
  /** True when this CLI can give a print launch read-only helpers on another model. */
  readonly hasHelpers: boolean;
  /** True when `paidUseLimit` can see paid use past the plan's limit in this CLI's stream; false means swarmloop cannot see it, so the person's paid-use setting reads on there. */
  readonly readsPaidUse: boolean;
  readonly priceSource: string;
  /** The page that lists the context window of each model, read daily like priceSource. Null for a runtime with no such page. */
  readonly contextSource: string | null;
  /** The lifetime of the prompt cache this CLI writes, which says which cache-write column of the price page its writes are priced at. Null when it is not known. */
  readonly cacheMinutes: number | null;
  credential(keys: RuntimeKeys): { name: string; value: string };
  /** The secrets of these keys that this runtime launches with. */
  secrets(keys: RuntimeKeys): string[];
  /** The provider limit the end of a launch reports, or null when it is no limit: an auth, billing, network or context error is none. */
  classifyLimit(input: LimitInput): LimitHit | null;
  /** The limit one stream line says the launch has passed into paid use past the plan's limit, or null. */
  paidUseLimit(line: string): LimitHit | null;
  /**
   * The launch's usage that one stream line reports as final, since the previous line that did, or null for a line that
   * reports none. The lines before it only give the live figures; the CLI's final usage replaces them.
   */
  finalUsage(line: string): FinalUsage | null;
  /** What one line of this CLI's stream says, or null when the line is not a stream event. */
  readStreamLine(line: string): StreamPiece | null;
  /** How this CLI's stream records read as readable-log events; null for a record that is not one of its own. */
  readonly logEvent: LogEventReader;
  /** How many times the agent changed files through the shell, in the stream a launch wrote. 0 for a CLI whose stream has no such calls. */
  countShellEdits(output: string): number;
  /**
   * The model host the launch could not reach after the CLI's own retries, or null. An answer, an answer without a result block, a
   * usage limit, an auth or billing error give null.
   */
  classifyOutage(input: LimitInput): ModelHostOutage | null;
  /** The rule file names the CLI loads by itself from its working directory. */
  ownRuleFiles(): readonly string[];
  briefArgs(): string[];
  /** The CLI args that let the agent read one more directory. */
  readDirArgs(dir: string): string[];
  /**
   * The CLI args that give the agent the text of a file as its system instructions on every launch. None for a CLI
   * without instructions that a resumed chat is known to keep: its launch puts the text at the head of the message.
   */
  instructionsArgs(path: string): string[];
  /**
   * True when a chat keeps the instructions of its first request and sends them again on every resume, whatever file a
   * later launch passes. A launch whose instructions differ from those also puts them at the head of its message.
   */
  readonly keepsFirstInstructions: boolean;
  printArgs(input: AgentPrintInput): string[];
  /** Files written into the CLI home before every print launch. */
  homeFiles(): HomeFile[];
  /** The text without the runtime's own signature lines, every other line as it is. It does not trim. */
  withoutSignature(text: string): string;
  /** The levels this CLI supports for a model. None when it has no way to set one. */
  efforts(model: string): readonly Effort[];
  /** The launch with the level applied to arguments that are already built. */
  withEffort(launch: EffortLaunch, level: Effort): EffortLaunch;
  /** The CLI arguments that print its model ids, or null when the levels do not depend on a list. */
  modelListArgs(): string[] | null;
  /** Takes what the model list printed. A runtime whose levels do not depend on a list ignores it. */
  useModelList(output: string): void;
  /** False while the levels need a model list that has not been read yet. True for a runtime that needs none. */
  listLoaded(): boolean;
  /** The id the CLI takes for a model its price page names: the page and the CLI can spell one model differently. */
  modelId(priced: string): string;
  /** The credential for a container behind the egress proxy. */
  egressCredential(credential: { name: string; value: string }, api: string): EgressCredential;
  /** The env settings this CLI may get behind the egress proxy, on top of its placeholder key. */
  egressSettings(api: string): { name: string; value: string }[];
  /** True when a launch in this mode gets the work tree read-only, so the agent cannot edit it. */
  mountsTreeReadOnly(mode: string | undefined): boolean;
  /** The value a launch gets for this credential. */
  launchValue(
    credential: { name: string; value: string; owner?: string | null },
    context: { dataDir: string; clock: Clock },
  ): Promise<string>;
  /** Prepares the CLI's stored chat before a resumed launch. */
  beforeResume(statePath: string, chatId: string, mode: string | undefined): void;
}
