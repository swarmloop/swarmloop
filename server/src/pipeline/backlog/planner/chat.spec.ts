import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { memoryStoredModels, seedContexts } from '../../../agent/models/stored-models.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { Agent } from '../../../config/agents/agents';
import { sessionSlot } from '../../../agent/run/session';
import { sessionHome } from '../../../history/accounts/session-group';
import type { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import { agentStateDir } from '../../../sandbox/launch/launch';
import { plannerChatFor } from './chat';
import { plannerChatKey } from './chat-key';

const AGENT: Agent = { runtime: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const KEY = plannerChatKey(7);

type Last = { runtime: string; model: string; effort: string | null; lastPromptTokens: number | null };
const lastOf = (over: Partial<Last> = {}): Last => ({
  runtime: 'claude',
  model: 'claude-opus-5-5',
  effort: 'high',
  lastPromptTokens: 1000,
  ...over,
});

/** A store of context windows as a refresh stores them. */
function contextsOf(contexts: Record<string, number>) {
  const { stored, rows } = memoryStoredModels(new FakeClock());
  seedContexts(rows, 'claude', contexts);
  return stored;
}

describe('plannerChatFor', () => {
  let root: string;
  let steps: AgentStepRepository;
  beforeEach(() => {
    steps = memoryAgentSteps();
    root = mkdtempSync(join(tmpdir(), 'planner-chat-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A stored chat of the backlog: its stored session and its CLI state folder. */
  async function storeChat(runtime = 'claude'): Promise<void> {
    mkdirSync(agentStateDir(root, KEY, sessionHome('backlog-plan')), { recursive: true });
    await sessionSlot(steps, { runKey: KEY, chatKey: KEY, home: sessionHome('backlog-plan'), runtime }).save({
      chatId: 'chat-1',
      resumed: true,
      completed: true,
      killReason: null,
    });
  }
  const ask = (
    last: Last | null,
    agent: Agent = AGENT,
    share = 0.5,
    models = contextsOf({ 'claude-opus-5-5': 1_000_000 }),
  ) => plannerChatFor({ root, steps, share, models, calls: { lastCallOfChat: async () => last as never } }, 7, agent);

  it('resumes the stored chat of the backlog that the same agent last used and that is under its share', async () => {
    await storeChat();
    expect(await ask(lastOf({ lastPromptTokens: 499_999 }))).toEqual({ chatKey: KEY, resume: true, reason: null });
  });

  it('starts anew when no chat is stored', async () => {
    expect(await ask(lastOf())).toEqual({ chatKey: KEY, resume: false, reason: 'no stored chat' });
  });

  it('starts anew when the chat state folder is gone or the call log has no call of the chat', async () => {
    await storeChat();
    expect((await ask(null)).reason).toBe('no stored chat');
    rmSync(agentStateDir(root, KEY, sessionHome('backlog-plan')), { recursive: true });
    expect((await ask(lastOf())).reason).toBe('no stored chat');
  });

  it('starts anew on another runtime, model or effort than the chat last ran on', async () => {
    await storeChat();
    expect((await ask(lastOf({ model: 'claude-sonnet-5-5' }))).reason).toBe('agent changed');
    expect((await ask(lastOf({ effort: 'xhigh' }))).reason).toBe('agent changed');
    expect((await ask(lastOf({ runtime: 'codex' }))).reason).toBe('agent changed');
    expect((await ask(lastOf(), { runtime: 'codex', model: 'gpt' })).reason).toBe('no stored chat');
  });

  it('starts anew when the last prompt reached its share of the context', async () => {
    await storeChat();
    const past = await ask(lastOf({ lastPromptTokens: 500_000 }));
    expect(past).toEqual({ chatKey: KEY, resume: false, reason: 'chat past its size limit' });
    expect((await ask(lastOf({ lastPromptTokens: 500_000 }), AGENT, 0.6)).resume).toBe(true);
  });

  it('resumes its chat when the size of the model context is not known', async () => {
    await storeChat('codex');
    const agent: Agent = { runtime: 'codex', model: 'unknown-model' };
    const last = lastOf({ runtime: 'codex', model: 'unknown-model', effort: null, lastPromptTokens: 10_000_000 });
    expect(await ask(last, agent)).toEqual({ chatKey: KEY, resume: true, reason: null });
  });

  it('keeps its chat on a model whose context window the refresh stored, and on one with no stored window', async () => {
    await storeChat();
    const agent: Agent = { runtime: 'claude', model: 'claude-opus-5-6', effort: 'high' };
    const last = lastOf({ model: 'claude-opus-5-6', lastPromptTokens: 499_999 });
    const stored = contextsOf({ 'claude-opus-5-6': 1_000_000 });
    expect(await ask(last, agent, 0.5, stored)).toEqual({ chatKey: KEY, resume: true, reason: null });
    expect(await ask(last, agent, 0.5, contextsOf({}))).toEqual({ chatKey: KEY, resume: true, reason: null });
  });
});
