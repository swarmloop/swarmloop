import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunResult } from './result';
import { chatMissingAnswer, loopHint, relaunchPlan, resumableChat, sessionOf, sessionSlot } from './session';
import { memoryAgentSteps } from '../../testing/memory-agent-steps';
import { RESULT_AS_BEFORE } from '../../agent-result/result-prompt';

const CHAT = { chatId: 'c1', resumed: false, completed: true, killReason: null };
const budget = { halted: false, attempts: 1, maxLaunches: 3 };

function crashed(output: string, resumed: boolean): AgentRunResult {
  return {
    responseText: '',
    chatId: 'c1',
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    killReason: null,
    exitCode: 1,
    output,
    resumed,
    calls: 1,
    samples: [],
    durationMs: 1,
    startedAt: '',
    finishedAt: '',
  };
}

describe('chats whose state was removed', () => {
  it('resumes a stored chat only while the agent state of its step exists', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chat-'));
    const steps = memoryAgentSteps();
    await sessionSlot(steps, { runKey: 'PROJ-1', chatKey: 'PROJ-1', home: 'implement', runtime: 'cursor' }).save(CHAT);

    expect(await resumableChat(steps, root, 'PROJ-1', 'implement-improve', 'cursor')).toBeNull();
    mkdirSync(join(root, 'data', 'runs', 'PROJ-1', 'agent-state', 'implement'), { recursive: true });
    expect((await resumableChat(steps, root, 'PROJ-1', 'implement-improve', 'cursor'))?.chatId).toBe('c1');
  });

  it('shares one stored chat between the steps of a session home', async () => {
    const steps = memoryAgentSteps();
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chat-'));
    mkdirSync(join(root, 'data', 'runs', 'PROJ-1', 'agent-state', 'plan'), { recursive: true });
    await sessionSlot(steps, { runKey: 'PROJ-1', chatKey: 'PROJ-1', home: 'plan', runtime: 'cursor' }).save(CHAT);
    expect((await resumableChat(steps, root, 'PROJ-1', 'research', 'cursor'))?.chatId).toBe('c1');
  });
});

describe('the session slot', () => {
  const place = { runKey: 'run', chatKey: 'chat', home: 'plan' };

  it('saves a session with its runtime and model and reads it back', async () => {
    const slot = sessionSlot(memoryAgentSteps(), { ...place, runtime: 'cursor' });
    await slot.save({ ...CHAT, model: 'm', resultName: 'plan' });
    expect(await slot.read()).toEqual({ ...CHAT, runtime: 'cursor', model: 'm', resultName: 'plan' });
  });

  it('reads a session saved before the agent named its chat as no chat to resume', async () => {
    const slot = sessionSlot(memoryAgentSteps(), { ...place, runtime: 'cursor' });
    await slot.save({ ...CHAT, chatId: null, completed: false, killReason: 'time' });
    expect((await slot.read())?.chatId).toBeNull();
  });

  it('reads a chat only for the agent that opened it', async () => {
    const steps = memoryAgentSteps();
    await sessionSlot(steps, { ...place, runtime: 'cursor' }).save(CHAT);
    expect(await sessionSlot(steps, { ...place, runtime: 'claude' }).read()).toBeNull();
    expect((await sessionSlot(steps, { ...place, runtime: 'cursor' }).read())?.chatId).toBe('c1');
  });

  it('gives the state of a stored row of the same runtime, none for another runtime, and no chat id for an empty one', async () => {
    const steps = memoryAgentSteps();
    const slot = sessionSlot(steps, { ...place, runtime: 'cursor' });
    await slot.save({ ...CHAT, model: 'm' });
    const row = await steps.session('chat', 'plan');

    expect(sessionOf(row, 'cursor')).toEqual({ ...CHAT, runtime: 'cursor', model: 'm' });
    expect(sessionOf(row, 'claude')).toBeNull();
    expect(sessionOf(null, 'cursor')).toBeNull();
    await slot.save({ ...CHAT, chatId: null });
    expect(sessionOf(await steps.session('chat', 'plan'), 'cursor')?.chatId).toBeNull();
  });

  it('drops the session and counts launches on the run key', async () => {
    const steps = memoryAgentSteps();
    const slot = sessionSlot(steps, { ...place, runtime: 'cursor' });
    await slot.save(CHAT);
    await slot.countLaunch('plan');
    await slot.drop();
    expect(await slot.read()).toBeNull();
    expect((await steps.launchesOf('run')).get('plan') ?? 0).toBe(1);
  });

  it('does not retry a crash on a chat id the CLI says does not exist', () => {
    const attempt = crashed('Error: chat c1 not found', true);

    expect(chatMissingAnswer(attempt)).toBe(true);
    expect(relaunchPlan({ attempt, chatId: 'c1', continuePrompt: null, endedEarlyUsed: false, budget })).toBeNull();
  });

  it('still retries an ordinary crash of a resumed chat', () => {
    const attempt = crashed('segfault', true);

    expect(relaunchPlan({ attempt, chatId: 'c1', continuePrompt: null, endedEarlyUsed: false, budget })).toMatchObject({
      chatId: 'c1',
      resumed: true,
    });
  });
});

describe('relaunch after a loop kill', () => {
  const looped = { ...crashed('', true), killReason: 'loop' as const };
  const base = { attempt: looped, chatId: 'c1', continuePrompt: null, endedEarlyUsed: false, budget };

  it('goes on in the same chat with the hint', () => {
    const prompt = loopHint('npm test', 'Cannot find module x');

    expect(prompt).toContain('npm test');
    expect(prompt).toContain('Cannot find module x');
    expect(prompt).toContain('Try a different approach or explain why it cannot pass');
    expect(relaunchPlan({ ...base, loopPrompt: prompt })).toEqual({ chatId: 'c1', resumed: true, prompt });
  });

  it('does not relaunch when the loop ends the step, or when the budget is used', () => {
    expect(relaunchPlan({ ...base, loopPrompt: null })).toBeNull();
    expect(relaunchPlan({ ...base, loopPrompt: 'hint', budget: { ...budget, attempts: 3 } })).toBeNull();
  });
});

describe('result endings of runner continuations', () => {
  it.each(['time', 'idle', null] as const)('uses the supplied result ending after a %s stop', (killReason) => {
    const attempt = {
      ...crashed('', true),
      exitCode: killReason === null ? 0 : 1,
      killReason,
      backgroundKilled: killReason === null,
    };
    const next = relaunchPlan({
      attempt,
      chatId: 'c1',
      continuePrompt: undefined,
      endedEarlyUsed: false,
      budget,
      ending: RESULT_AS_BEFORE,
    });
    expect(next?.prompt?.endsWith(RESULT_AS_BEFORE)).toBe(true);
    expect(next?.prompt).not.toContain('sections');
  });

  it('ends a loop hint with the same result reminder', () => {
    expect(loopHint('npm test', 'error', RESULT_AS_BEFORE).endsWith(RESULT_AS_BEFORE)).toBe(true);
  });
});
