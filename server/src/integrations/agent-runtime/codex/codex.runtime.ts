import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { Effort } from '../../../contract/steps/effort';
import type { LimitHit } from '../runtime-limit';
import type { FinalUsage } from '../runtime-usage';
import { AbstractAgentRuntime } from '../abstract-agent-runtime';
import type { AgentPrintInput, EffortLaunch, PromptCache, EgressCredential, RuntimeKeys } from '../agent-runtime';
import { CodexConnection } from './connection';
import { codexFinalUsage } from './final-usage';
import { CODEX_LIMITS } from './limit';
import { CODEX_OUTAGES } from './outage';

export const CODEX_KEY_PLACEHOLDER = 'sk-swarmloop-egress-placeholder';

const CODEX_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

export class CodexRuntime extends AbstractAgentRuntime {
  readonly name = 'codex' as const;
  readonly command = 'codex' as const;
  readonly syncsChatMode = false;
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

  /** Null for every line: this CLI's paid-use signal is not read yet, so swarmloop cannot see paid use here. */
  paidUseLimit(_line: string): LimitHit | null {
    return null;
  }

  finalUsage(line: string): FinalUsage | null {
    return codexFinalUsage(line);
  }

  secrets(keys: RuntimeKeys): string[] {
    return [keys.codexAuth, keys.codexApiKey].filter(Boolean);
  }

  credential(keys: RuntimeKeys): { name: string; value: string } {
    if (keys.codexAuth !== '') {
      return { name: 'CODEX_AUTH', value: keys.codexAuth };
    }
    if (keys.codexApiKey !== '') {
      return { name: 'CODEX_API_KEY', value: keys.codexApiKey };
    }
    throw new SwarmloopError('CODEX_AUTH or CODEX_API_KEY is missing');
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
