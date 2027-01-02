import type { SettingsBody } from '../../../contract/api';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { runSettingsOf } from '../../../testing/run-settings.spec-helpers';
import { memoryAgentSteps, seedSession } from '../../../testing/memory-agent-steps';
import { tmpdir } from 'os';
import { join } from 'path';
import { mergeRequestText } from '../../../agent-result/definitions/implementation/merge-request-text';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import type { AppConfig } from '../../../config/env/env';
import type { RunEntity } from '../../../history/entities';
import { sessionHome } from '../../../history/accounts/session-group';
import { agentStateDir } from '../../../sandbox/launch/launch';
import type { AgentDoor } from '../agent-start/agent-door';
import type { AgentLaunchRequest } from '../agent-start/agent-launch-request';
import { mountsForStep } from '../../../git/repo-names';
import type { RepositoryAccess } from '../git-work/repository-access';
import { ImplementChat } from './implement-chat';
import { result } from '../../plan/plan.step.spec-helpers';

const KEY = 'PROJ-1';
const RUN = { key: KEY, parentRunId: null, targetPath: null } as unknown as RunEntity;

describe('implement chat', () => {
  let dir: string;
  let requests: AgentLaunchRequest[];
  let answer: Record<string, unknown>;
  let failure: Error | null;

  let steps = memoryAgentSteps();
  const door = {
    get agentSteps() {
      return steps;
    },
    outside: async (_start: unknown, request: AgentLaunchRequest) => {
      requests.push(request);
      if (failure) throw failure;
      return { ...result(''), ...answer };
    },
  } as unknown as AgentDoor;

  function chat(settings = runSettingsOf()): ImplementChat {
    const config = {
      env: {
        SWARMLOOP_ROOT: dir,
        AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
        AGENTS_IMPLEMENT: 'cursor:grok-4.7',
        AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
        AGENTS_SUBTASK_PLAN: '',
        AGENTS_SUBTASK_IMPLEMENT: '',
        AGENTS_SUBTASK_REVIEW: '',
        AGENTS_READ: '',
        READ_ROLES: '',
        EPIC_EFFORT: '',
        IMPLEMENT_TIMEOUT_MS: 1000,
      },
    } as unknown as AppConfig;
    const access = {
      mounts: async (_run: unknown, dir: string, key: string, repos: string[], target: string | null) =>
        mountsForStep(dir, key, repos, target),
    } as unknown as RepositoryAccess;
    return new ImplementChat(door, config, access, settings);
  }

  async function storeImplementChat(): Promise<void> {
    mkdirSync(agentStateDir(dir, KEY, sessionHome('implement')), { recursive: true });
    await seedSession(steps, KEY, 'implement', { chatId: 'chat-7', runtime: 'cursor' });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'swarmloop-implement-chat-'));
    mkdirSync(join(dir, 'worktrees', KEY, 'demo'), { recursive: true });
    requests = [];
    steps = memoryAgentSteps();
    answer = { resultValue: { text: 'filled' } };
    failure = null;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('asks in the implement chat of the run when it has one, with no file edits', async () => {
    await storeImplementChat();
    expect(await chat().ask(RUN, ['demo'], 'fill it', mergeRequestText)).toEqual({ value: { text: 'filled' } });
    expect(requests[0]).toMatchObject({ step: 'implement', tools: 'none', mode: 'plan', prompt: 'fill it' });
    expect(requests[0]?.result).toBe(mergeRequestText);
    // The question is a launch of the implement role: its skill comes as instructions, not in the message.
    expect(requests[0]?.instructionsFor?.('claude')).toContain('# Implement');
  });

  it("asks on the agent its starter saved now, not the run's older copy, in their language", async () => {
    const saved: Record<string, SettingsBody> = {
      ann: { language: 'uk', agents: { main: { implement: [{ runtime: 'cursor', model: 'saved-build' }] } } },
    };
    const run = {
      ...RUN,
      startedBy: 'ann',
      agents: { main: { implement: [{ runtime: 'cursor', model: 'old-build' }] } },
    } as unknown as RunEntity;
    await chat(runSettingsOf(saved)).ask(run, ['demo'], 'fill it', mergeRequestText);
    expect(requests[0]).toMatchObject({ model: 'saved-build', language: 'uk' });
    expect((run as { agents: unknown }).agents).toEqual({
      main: { implement: [{ runtime: 'cursor', model: 'old-build' }] },
    });
  });

  it('throws HostUnavailable when the model host did not answer', async () => {
    const down = new HostUnavailable('api.anthropic.com', 'API Error: 502', '2026-11-12T15:00:00.000Z');
    failure = down;
    await expect(chat().ask(RUN, ['demo'], 'fill it', mergeRequestText)).rejects.toBe(down);
  });

  it('starts a chat of the implement agent when the run has none', async () => {
    await chat().ask(RUN, ['demo'], 'fill it', mergeRequestText);
    expect(requests[0]).toMatchObject({ step: 'merge-request', runtime: 'cursor', model: 'grok-4.7', tools: 'none' });
  });

  it('gives the reason when the agent fails or gives no result', async () => {
    answer = { exitCode: 1, output: 'usage limit' };
    const failed = await chat().ask(RUN, ['demo'], 'fill it', mergeRequestText);
    expect(failed).toEqual({ error: expect.stringContaining('implement failed') });
    answer = {};
    expect(await chat().ask(RUN, ['demo'], 'fill it', mergeRequestText)).toEqual({
      error: 'the implement agent gave no merge_request_text',
    });
  });
});
