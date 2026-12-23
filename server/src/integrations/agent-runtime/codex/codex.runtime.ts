import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { Clock } from '../../../core/clock';
import type { Effort } from '../../../contract/steps/effort';
import type { LimitHit } from '../runtime-limit';
import type { FinalUsage } from '../runtime-usage';
import type { StreamPiece } from '../runtime-stream';
import { readCodexStreamLine } from './stream-line';
import { codexEvent } from './log-events';
import { AbstractAgentRuntime } from '../abstract-agent-runtime';
import type { AgentPrintInput, EffortLaunch, PromptCache, EgressCredential, RuntimeKeys } from '../agent-runtime';
import { CodexAuthStore, codexAuthDeps } from './auth';
import { CodexConnection } from './connection';
import { codexFinalUsage } from './final-usage';
import { CODEX_LIMITS } from './limit';
import { CODEX_OUTAGES } from './outage';

export const CODEX_KEY_PLACEHOLDER = 'sk-swarmloop-egress-placeholder';

const CODEX_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

export class CodexRuntime extends AbstractAgentRuntime {
  readonly name = 'codex' as const;
  readonly command = 'codex' as const;
  readonly displayName = 'Codex';
  readonly planModeHasPlanTool = false;
  // Not read for Codex 0.167.0 in this change: no helper is declared, and a print launch is as before.
  readonly hasHelpers = false;
  readonly readsPaidUse = false;
  readonly priceSource = 'https://platform.openai.com/docs/pricing';
  readonly apiHosts = ['api.openai.com', 'auth.openai.com', '*.chatgpt.com'];
  readonly connection = new CodexConnection();
  readonly credentialNames = ['CODEX_AUTH', 'CODEX_API_KEY'];
  promptCache(_model: string): PromptCache | null {
    return null;
  }
  contextTokens(_model: string): number | null {
    return null;
  }

  protected readonly limits = CODEX_LIMITS;
  protected readonly outages = CODEX_OUTAGES;
  protected readonly modelHost = 'api.openai.com';
  private readonly authStores = new Map<string, CodexAuthStore>();

  /** Null for every line: this CLI's paid-use signal is not read yet, so swarmloop cannot see paid use here. */
  paidUseLimit(_line: string): LimitHit | null {
    return null;
  }

  finalUsage(line: string): FinalUsage | null {
    return codexFinalUsage(line);
  }

  readStreamLine(line: string): StreamPiece | null {
    return readCodexStreamLine(line);
  }

  readonly logEvent = codexEvent;

  secrets(keys: RuntimeKeys): string[] {
    return [keys['CODEX_AUTH'] ?? '', keys['CODEX_API_KEY'] ?? ''].filter(Boolean);
  }

  credential(keys: RuntimeKeys): { name: string; value: string } {
    const auth = keys['CODEX_AUTH'] ?? '';
    if (auth !== '') {
      return { name: 'CODEX_AUTH', value: auth };
    }
    const apiKey = keys['CODEX_API_KEY'] ?? '';
    if (apiKey !== '') {
      return { name: 'CODEX_API_KEY', value: apiKey };
    }
    throw new SwarmloopError('CODEX_AUTH or CODEX_API_KEY is missing');
  }

  /** Plan and ask launches get the tree read-only: Codex runs with its own sandbox off, so the mount is what holds it back. */
  override mountsTreeReadOnly(mode: string | undefined): boolean {
    return mode === 'plan' || mode === 'ask';
  }

  /** The subscription login, refreshed once by the server so parallel containers never race on it. */
  override async launchValue(
    credential: { name: string; value: string; owner?: string | null },
    context: { dataDir: string; clock: Clock },
  ): Promise<string> {
    if (credential.name !== 'CODEX_AUTH') {
      return credential.value;
    }
    const dir = join(context.dataDir, 'codex');
    let store = this.authStores.get(dir);
    if (!store) {
      store = new CodexAuthStore(dir, codexAuthDeps(context.clock));
      this.authStores.set(dir, store);
    }
    return store.current(credential.value, credential.owner ?? 'env');
  }

  /**
   * With an API key Codex reads its base URL from `openai_base_url`, sends the placeholder, and the proxy sends the
   * key. A ChatGPT login refreshes its own tokens, so it stays in the container.
   */
  override egressCredential(credential: { name: string; value: string }, api: string): EgressCredential {
    if (credential.name !== 'CODEX_API_KEY') {
      return { env: [credential] };
    }
    return {
      env: [{ name: 'CODEX_API_KEY', value: CODEX_KEY_PLACEHOLDER }],
      args: ['-c', `openai_base_url="${api}/v1"`],
      api: { upstream: 'https://api.openai.com', header: 'authorization', value: `Bearer ${credential.value}` },
    };
  }

  // Codex 0.167.0 loads AGENTS.md: https://developers.openai.com/codex/guides/agents-md
  ownRuleFiles(): readonly string[] {
    return ['AGENTS.md'];
  }

  briefArgs(): string[] {
    return ['--add-dir', '/work/brief'];
  }

  readDirArgs(dir: string): string[] {
    return ['--add-dir', dir];
  }

  override printArgs(input: AgentPrintInput): string[] {
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-m',
      input.model,
      '--dangerously-bypass-approvals-and-sandbox',
    ];
    if (input.resumeChatId) {
      args.push('resume', input.resumeChatId);
    }
    args.push(input.prompt);
    return args;
  }

  override efforts(_model: string): readonly Effort[] {
    return CODEX_EFFORTS;
  }

  override withEffort(launch: EffortLaunch, level: Effort): EffortLaunch {
    return this.insertAfterModel(launch, '-m', ['-c', `model_reasoning_effort=${level}`]);
  }

  protected override partialOutputFlag(): string | null {
    return null;
  }
}
