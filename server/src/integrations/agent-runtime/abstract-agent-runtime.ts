import type { Effort } from '../../contract/steps/effort';
import type { Clock } from '../../core/clock';
import type { LogEventReader } from '../../contract/readable-log/events';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type {
  AgentPrintInput,
  AgentRuntime,
  EffortLaunch,
  EgressCredential,
  HomeFile,
  RuntimeKeys,
  RuntimeName,
} from './agent-runtime';
import { classifyLimit, type LimitHit, type LimitInput, type LimitRule } from './runtime-limit';
import { classifyOutage, type ModelHostOutage, type OutageRule } from './runtime-outage';
import type { StreamPiece } from './runtime-stream';
import type { FinalUsage } from './runtime-usage';

export abstract class AbstractAgentRuntime implements AgentRuntime {
  abstract readonly name: RuntimeName;
  abstract readonly command: 'agent' | 'claude' | 'codex';
  abstract readonly displayName: string;
  abstract readonly planModeHasPlanTool: boolean;
  abstract readonly hasHelpers: boolean;
  abstract readonly readsPaidUse: boolean;
  abstract readonly priceSource: string;
  abstract readonly contextSource: string | null;
  abstract readonly cacheMinutes: number | null;

  get component(): `agent-${RuntimeName}` {
    return `agent-${this.name}`;
  }

  abstract readonly apiHosts: readonly string[];
  abstract readonly credentialNames: readonly string[];
  /** The samples of this CLI's limit texts. */
  protected abstract readonly limits: readonly LimitRule[];
  /** The samples of this CLI's outage of its model host. */
  protected abstract readonly outages: readonly OutageRule[];
  /** The API host this CLI's model answers from. */
  protected abstract readonly modelHost: string;

  classifyLimit(input: LimitInput): LimitHit | null {
    return classifyLimit(this.limits, input);
  }

  abstract paidUseLimit(line: string): LimitHit | null;

  abstract finalUsage(line: string): FinalUsage | null;

  abstract readStreamLine(line: string): StreamPiece | null;

  abstract readonly logEvent: LogEventReader;

  /** A CLI whose stream has no shell-edit tool calls counts none. */
  countShellEdits(_output: string): number {
    return 0;
  }

  classifyOutage(input: LimitInput): ModelHostOutage | null {
    return classifyOutage(this.outages, this.modelHost, input);
  }

  /** By default the key stays in the container: the vendor's login does not allow a stand-in. */
  egressCredential(credential: { name: string; value: string }, _api: string): EgressCredential {
    return { env: [credential] };
  }

  egressSettings(_api: string): { name: string; value: string }[] {
    return [];
  }

  mountsTreeReadOnly(_mode: string | undefined): boolean {
    return false;
  }

  launchValue(
    credential: { name: string; value: string; owner?: string | null },
    _context: { dataDir: string; clock: Clock },
  ): Promise<string> {
    return Promise.resolve(credential.value);
  }

  beforeResume(_statePath: string, _chatId: string, _mode: string | undefined): void {}

  abstract credential(keys: RuntimeKeys): { name: string; value: string };
  abstract secrets(keys: RuntimeKeys): string[];

  abstract ownRuleFiles(): readonly string[];

  abstract briefArgs(): string[];

  abstract readDirArgs(dir: string): string[];

  readonly keepsFirstInstructions: boolean = false;

  instructionsArgs(_path: string): string[] {
    return [];
  }

  printArgs(input: AgentPrintInput): string[] {
    const workspace = input.mounts[0]?.containerPath;
    if (!workspace) {
      throw new SwarmloopError('sandbox mount is missing');
    }
    const args = ['--print', '--output-format', 'stream-json'];
    const partial = this.partialOutputFlag();
    if (partial) {
      args.push(partial);
    }
    args.push('--model', input.model, ...this.workspaceArgs(workspace));
    if (input.resumeChatId) {
      args.push('--resume', input.resumeChatId);
    }
    this.appendPrintFlags(args, input);
    args.push(input.prompt);
    return args;
  }

  homeFiles(): HomeFile[] {
    return [];
  }

  withoutSignature(text: string): string {
    return text;
  }

  efforts(_model: string): readonly Effort[] {
    return [];
  }

  withEffort(launch: EffortLaunch, _level: Effort): EffortLaunch {
    return launch;
  }

  modelListArgs(): string[] | null {
    return null;
  }

  useModelList(_output: string): void {}

  listLoaded(): boolean {
    return true;
  }

  modelId(priced: string): string {
    return priced;
  }

  /** The launch with `items` put right after the value of `flag`, which puts them before the prompt. Unchanged when the flag is absent. */
  protected insertAfterModel(launch: EffortLaunch, flag: string, items: string[]): EffortLaunch {
    const at = launch.args.indexOf(flag);
    if (at < 0) {
      return launch;
    }
    const args = [...launch.args];
    args.splice(at + 2, 0, ...items);
    return { ...launch, args };
  }

  protected appendPrintFlags(_args: string[], _input: AgentPrintInput): void {}

  protected partialOutputFlag(): string | null {
    return null;
  }

  protected workspaceArgs(_workspace: string): string[] {
    return [];
  }
}
