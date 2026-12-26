import { EventEmitter } from 'events';
import { existsSync, mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { SystemClock } from '../../core/clock';
import type { LiveHub } from '../../live/live.hub';
import type { StepEventDraft } from '../../contract/steps/step-events';
import { runInStepScope } from '../../core/output/step-event-scope';
import { AGENT_CONTINUE, AgentProcessRunner } from './runner';
import { AGENT_BACKGROUND_KILLED_CONTINUE, sessionSlot } from './session';
import type { SessionSlot } from './input';
import { memoryAgentSteps } from '../../testing/memory-agent-steps';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { heldSpawn } from '../../sandbox/containers/container-gate.spec-helpers';
import { SERVER_PAUSE_NOTE } from '../../contract/states/server-pause';
import { agentStateDir, type SandboxLaunch } from '../../sandbox/launch/launch';
import { sessionHome } from '../../history/accounts/session-group';
import * as limits from '../limits/limits';
import { RunStop } from './stop';
import { config, fakeChild, input, pricedStored, sandbox, start } from './runner.spec-helpers';

describe('AgentProcessRunner brief directory', () => {
  it('records the result definition the prompt sent to the chat', async () => {
    const { session } = await start('result-definition', [{ chunks: [chatStream('chat-9')] }], {
      resumeChatId: null,
      resultName: 'rebase_resolution',
    });
    expect((await session.read())?.resultName).toBe('rebase_resolution');
  });

  it('keeps the prompt last so a variadic --add-dir cannot swallow it', async () => {
    const { launches } = await start('brief', [{ chunks: [chatStream('chat-9')] }], { resumeChatId: null });
    const command = launches[0]?.command ?? [];
    expect(command.at(-1)).toBe('follow up');
    const at = command.indexOf('--add-dir');
    expect(command[at + 1]).toBe('/work/brief');
    expect(command[at + 2]?.startsWith('--')).toBe(true);
  });
});

describe('AgentProcessRunner agent runtime', () => {
  it('launches the runtime of the input with its own credential and egress hosts, not the one of RUNTIME', async () => {
    const { launches } = await start(
      'other-runtime',
      [{ chunks: [chatStream('chat-9')] }],
      { resumeChatId: null, runtime: 'claude' },
      { CURSOR_API_KEY: 'cursor-key', ANTHROPIC_API_KEY: 'anthropic-key' },
    );
    const launch = launches[0];
    expect(launch.runtime).toBe('claude');
    expect(launch.command[0]).toBe('claude');
    expect(launch.env).toEqual([{ name: 'ANTHROPIC_API_KEY', value: 'anthropic-key' }]);
    expect(launch.allowHosts).toContain('api.anthropic.com');
  });

  it('launches a Claude agent with an effort at that level and clears the env override', async () => {
    const { launches } = await start('claude-effort', [{ chunks: [chatStream('chat-9')] }], {
      resumeChatId: null,
      runtime: 'claude',
      effort: 'high',
    });
    const launch = launches[0];
    expect(launch.command.join(' ')).toContain('--effort high');
    expect(launch.unsetEnv).toEqual(['CLAUDE_CODE_EFFORT_LEVEL']);
  });

  it('launches a Codex agent with an effort through its config flag', async () => {
    const { launches } = await start(
      'codex-effort',
      [{ chunks: [chatStream('chat-9')] }],
      { resumeChatId: null, runtime: 'codex', effort: 'high' },
      { CODEX_API_KEY: 'codex-key' },
    );
    const launch = launches[0];
    expect(launch.command.join(' ')).toContain('-c model_reasoning_effort=high');
    expect(launch.unsetEnv).toEqual([]);
  });

  it('launches an agent without an effort with no effort flag and no env change', async () => {
    const { launches } = await start('no-effort', [{ chunks: [chatStream('chat-9')] }], {
      resumeChatId: null,
      runtime: 'claude',
    });
    const launch = launches[0];
    expect(launch.command).not.toContain('--effort');
    expect(launch.unsetEnv).toEqual([]);
  });
});

describe('AgentProcessRunner output', () => {
  it('returns the stream of the launch and writes no output file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-resume-'));
    const spawn = jest.fn(() => Promise.resolve(fakeChild(['visit-new-stream\n'], 0)));
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
    );
    const result = await runner.run(input(root));
    expect(result.output).toContain('visit-new-stream');
  });

  it('keeps both streams from a bare-log crash retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-retry-'));
    const scripts = [
      { chunks: [] as string[], code: 1 },
      { chunks: ['second-stream\n'], code: 0 },
    ];
    const launches: SandboxLaunch[] = [];
    const spawn = jest.fn((launch: SandboxLaunch) => {
      launches.push(launch);
      const next = scripts.shift();
      if (!next) {
        return Promise.reject(new Error('unexpected spawn'));
      }
      return Promise.resolve(fakeChild(next.chunks, next.code));
    });
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
    );
    const result = await runner.run(input(root));
    expect(launches).toHaveLength(2);
    expect(result.output).toContain('process exited 1');
    expect(result.output).toContain('second-stream');
  });

  describe('counting the shell edits of a call', () => {
    const bash = (command: string): string =>
      `${JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] },
      })}\n`;
    const crashThenAnswer = [
      { chunks: [bash("sed -i 's/a/b/' a.ts")], code: 1 },
      { chunks: [bash("python3 - <<'EOF'\nprint(1)\nEOF")], code: 0 },
    ];

    it('counts the edits of every launch of a crash retry in the result of a Claude call', async () => {
      const { result } = await start(
        'shell-edits-claude',
        crashThenAnswer,
        { resumeChatId: null, runtime: 'claude' },
        { ANTHROPIC_API_KEY: 'anthropic-key' },
      );
      expect(result.shellEdits).toBe(2);
    });

    it('counts none for a runtime whose stream has no such calls', async () => {
      const { result } = await start(
        'shell-edits-codex',
        crashThenAnswer,
        { resumeChatId: null, runtime: 'codex' },
        {
          CODEX_API_KEY: 'codex-key',
        },
      );
      expect(result.shellEdits).toBe(0);
    });
  });
});

describe('AgentProcessRunner wait line', () => {
  it('writes no wait line when the agent starts at once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-nowait-'));
    const spawn = jest.fn(() => Promise.resolve(fakeChild(['agent-output\n'], 0)));
    const live = { log: jest.fn(), dropSpend: jest.fn(), changed: jest.fn() };
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
      live as unknown as LiveHub,
    );
    await runner.run(input(root, { resumeChatId: null }));
    const bodies = live.log.mock.calls.map(([entry]: [{ body?: string }]) => entry.body ?? '');
    expect(bodies.some((body) => body.startsWith('waiting for machine resources'))).toBe(false);
  });
});

describe('AgentProcessRunner while the server is paused', () => {
  it('starts no container and says so in the live log until the pause ends, then returns its result', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-paused-'));
    const gate = new ContainerGate();
    gate.pause();
    const reached = jest.fn();
    const spawn = jest.fn(
      heldSpawn(gate, () => {
        reached();
        return Promise.resolve(fakeChild(['agent-output\n'], 0));
      }),
    );
    let said!: () => void;
    const noted = new Promise<void>((resolve) => (said = resolve));
    const live = {
      log: jest.fn(({ body }: { body: string }) => body === `${SERVER_PAUSE_NOTE}\n` && said()),
      dropSpend: jest.fn(),
      changed: jest.fn(),
    };
    const clock = new FakeClock();
    const runner = new AgentProcessRunner(
      config(root),
      clock,
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
      live as unknown as LiveHub,
    );
    const running = runner.run(input(root, { resumeChatId: null }));
    await noted;
    expect(reached).not.toHaveBeenCalled();
    clock.advance(10 * 60_000);
    gate.resume();
    const result = await running;
    expect(reached).toHaveBeenCalledTimes(1);
    expect(result.output).toContain('agent-output');
  });
});

describe('AgentProcessRunner while every agent place is busy', () => {
  it('says it waits for a place, starts when one is free, and counts its time from its own start', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-place-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const gate = new ContainerGate(new AppConfig(testEnv({ AGENTS_PARALLEL: 1 })));
    const open = fakeChild([], 0);
    open.on = EventEmitter.prototype.on.bind(open);
    const children = [open, fakeChild(['agent-output\n'], 0)];
    const spawn = jest.fn(heldSpawn(gate, () => Promise.resolve(children.shift() as EventEmitter)));
    let said!: () => void;
    const noted = new Promise<void>((resolve) => (said = resolve));
    const live = {
      log: jest.fn(({ body }: { body: string }) => body === 'Waiting for a free agent place (1 of 1 busy)\n' && said()),
      dropSpend: jest.fn(),
      changed: jest.fn(),
    };
    const clock = new FakeClock();
    const runner = new AgentProcessRunner(
      config(root),
      clock,
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
      live as unknown as LiveHub,
    );
    const first = runner.run(input(root, { resumeChatId: null }));
    while (gate.running() < 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const second = runner.run(input(root, { resumeChatId: null }));
    await noted;
    expect(gate.agentWait('run1').steps).toEqual(['implement']);
    clock.advance(10 * 60_000);
    open.emit('close', 0);
    await first;
    const result = await second;
    expect(result.durationMs).toBe(0);
    expect(result.output).toContain('agent-output');
  });
});

describe('AgentProcessRunner limit continuation', () => {
  it('relaunches a time kill in the same chat and returns the folded result', async () => {
    const { result, launches } = await start(
      'time',
      [
        { chunks: [chatStream('chat-9', 'first-stream')] },
        { chunks: [doneStream('second-stream\nsummary:\n- done\n')] },
      ],
      { resumeChatId: null, timeLimitMs: 0 },
    );
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[0])).toBe('follow up');
    expect(resumeArg(launches[0])).toBeNull();
    expect(promptArg(launches[1])).toBe(AGENT_CONTINUE);
    expect(resumeArg(launches[1])).toBe('chat-9');
    expect(result.killReason).toBeNull();
    expect(result.chatId).toBe('chat-9');
    expect(result.calls).toBe(2);
    expect(result.responseText).toContain('summary:');
    expect(result.output).toContain('first-stream');
    expect(result.output).toContain('second-stream');
    expect(result.output).toContain('process killed: time');
  });

  it('takes a session total against none after a launch that reported no session total', async () => {
    const session = JSON.stringify({
      type: 'result',
      result: 'done',
      total_cost_usd: 5.4,
      usage: { input_tokens: 540, output_tokens: 54 },
    });
    const { result } = await start(
      'unreported',
      [{ chunks: [chatStream('chat-9', 'first-stream')] }, { chunks: [`${session}\n`] }],
      { resumeChatId: 'chat-9', timeLimitMs: 0, prior: { usd: 5, tokensIn: 500, tokensOut: 50 } },
    );
    // The killed launch left the chat with no reported total, so 5.4 counts whole and not as 0.4.
    expect(result.usd).toBeGreaterThan(5);
  });

  it('relaunches an idle kill the same way', async () => {
    const { result, launches } = await start(
      'idle',
      [{ chunks: [chatStream('chat-9', 'idle-stream')] }, { chunks: [doneStream('idle-done\n')] }],
      { resumeChatId: null },
      { IDLE_TIMEOUT_MS: 0 },
    );
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[1])).toBe(AGENT_CONTINUE);
    expect(resumeArg(launches[1])).toBe('chat-9');
    expect(result.killReason).toBeNull();
    expect(result.calls).toBe(2);
    expect(result.output).toContain('idle-stream');
    expect(result.output).toContain('idle-done');
    expect(result.output).toContain('process killed: idle');
  });

  it('uses a given continue prompt', async () => {
    const { launches } = await start(
      'prompt',
      [{ chunks: [chatStream('chat-9')] }, { chunks: [doneStream('done\n')] }],
      {
        resumeChatId: null,
        timeLimitMs: 0,
        continuePrompt: 'Finish the sections you already started.',
      },
    );
    expect(promptArg(launches[1])).toBe('Finish the sections you already started.');
    expect(promptArg(launches[1])).not.toBe(AGENT_CONTINUE);
  });

  it('does not relaunch a usd kill', async () => {
    const spy = jest.spyOn(limits, 'judgeLimits').mockReturnValue({ kill: 'usd', warn: false });
    try {
      const { result, launches } = await start('usd', [{ chunks: [chatStream('chat-9')] }], { resumeChatId: null });
      expect(launches).toHaveLength(1);
      expect(result.killReason).toBe('usd');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not relaunch a tokens kill', async () => {
    const { result, launches } = await start(
      'tokens',
      [{ chunks: [chatStream('chat-9')] }],
      { resumeChatId: null },
      { STEP_TOKEN_MAX: 0 },
    );
    expect(launches).toHaveLength(1);
    expect(result.killReason).toBe('tokens');
  });

  it('logs the 80% warning once', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const spy = jest.spyOn(limits, 'judgeLimits').mockReturnValue({ kill: null, warn: true });
    try {
      await start('warn', [{ chunks: [doneStream('done\n')] }], { resumeChatId: null });
      expect(warn).toHaveBeenCalledWith('m reached 80% of its limit');
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it('does not relaunch a halted run', async () => {
    const stop = new RunStop();
    stop.halt('run1');
    const { result, launches } = await start(
      'halt',
      [{ chunks: [chatStream('chat-9')] }],
      { resumeChatId: null, timeLimitMs: 0 },
      {},
      stop,
    );
    expect(launches).toHaveLength(1);
    expect(result.killReason).toBe('time');
  });

  it('keeps the prompt on a crash retry', async () => {
    const { launches } = await start('crash', [{ chunks: [], code: 1 }, { chunks: [doneStream('done\n')] }], {
      resumeChatId: null,
    });
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[1])).toBe('follow up');
  });

  /** Runs `start` inside a step scope and gives the events it recorded. */
  async function recorded(run: () => Promise<unknown>): Promise<StepEventDraft[]> {
    const events: StepEventDraft[] = [];
    const sink = (event: StepEventDraft): Promise<void> => {
      events.push(event);
      return Promise.resolve();
    };
    await runInStepScope(
      { runId: 1, attemptId: 'attempt-1', step: 'implement', root: '/', clock: new FakeClock(), sink },
      run,
    );
    return events;
  }

  it('records agent.relaunched with its chat and reason when it launches again in the same chat', async () => {
    const events = await recorded(() =>
      start(
        'relaunched',
        [{ chunks: [chatStream('chat-9', 'first-stream')] }, { chunks: [doneStream('second\nsummary:\n- done\n')] }],
        { resumeChatId: null, timeLimitMs: 0 },
      ),
    );
    expect(events.filter((event) => event.kind === 'agent.relaunched')).toMatchObject([
      { chatId: 'chat-9', reason: 'continued' },
    ]);
  });

  it('passes each launch its own stream to onOutput and resends nothing of the earlier one on a relaunch', async () => {
    const chunks: string[] = [];
    await start(
      'relaunch-stream',
      [
        { chunks: [chatStream('chat-9', 'first-stream')] },
        { chunks: [doneStream('second-stream\nsummary:\n- done\n')] },
      ],
      { resumeChatId: null, timeLimitMs: 0, onOutput: (chunk) => chunks.push(chunk) },
    );
    const streamed = chunks.join('');
    expect(streamed.split('first-stream')).toHaveLength(2);
    expect(streamed.split('second-stream')).toHaveLength(2);
    expect(streamed).not.toContain('process started');
  });

  it('records no relaunch when a launch goes to a new chat or the launch is the first', async () => {
    const events = await recorded(() =>
      start('norelaunch', [{ chunks: [chatStream(null)] }], { resumeChatId: null, timeLimitMs: 0 }),
    );
    expect(events.some((event) => event.kind === 'agent.relaunched')).toBe(false);
  });

  it('passes the end line of a killed launch through onOutput, so the parser stores it', async () => {
    const chunks: string[] = [];
    await start('endline', [{ chunks: [chatStream(null)] }], {
      resumeChatId: null,
      timeLimitMs: 0,
      onOutput: (chunk) => chunks.push(chunk),
    });
    expect(chunks.at(-1)).toBe('\nprocess killed: time\n');
  });

  it('passes the end line of a clean exit through onOutput', async () => {
    const chunks: string[] = [];
    await start('endclean', [{ chunks: [doneStream('done\n')] }], { onOutput: (chunk) => chunks.push(chunk) });
    expect(chunks.at(-1)).toMatch(/^\nprocess exited 0\n$/);
  });

  it('does not relaunch when the attempt has no chat id', async () => {
    const { result, launches } = await start('noch', [{ chunks: [chatStream(null)] }], {
      resumeChatId: null,
      timeLimitMs: 0,
    });
    expect(launches).toHaveLength(1);
    expect(result.killReason).toBe('time');
    expect(result.chatId).toBeNull();
  });

  it('does not continue a chat that opts out', async () => {
    const { result, launches } = await start('opt', [{ chunks: [chatStream('chat-9')] }], {
      resumeChatId: null,
      timeLimitMs: 0,
      continuePrompt: null,
    });
    expect(launches).toHaveLength(1);
    expect(result.killReason).toBe('time');
  });

  it('counts a time kill and a crash toward the same launch cap', async () => {
    const { result, launches } = await start(
      'cap',
      [
        { chunks: [chatStream('chat-9', 'time-1')], advance: 10_000 },
        { chunks: [chatStream('chat-9', 'crash-1')], code: 1 },
        { chunks: [chatStream('chat-9', 'time-2')], advance: 10_000 },
        { chunks: [doneStream('should-not-run')] },
      ],
      { resumeChatId: null, timeLimitMs: 10_000 },
    );
    expect(launches).toHaveLength(3);
    expect(promptArg(launches[0])).toBe('follow up');
    expect(resumeArg(launches[0])).toBeNull();
    expect(promptArg(launches[1])).toBe(AGENT_CONTINUE);
    expect(promptArg(launches[2])).toBe(AGENT_CONTINUE);
    expect(resumeArg(launches[2])).toBe('chat-9');
    expect(result.killReason).toBe('time');
    expect(result.calls).toBe(3);
    expect(result.output).toContain('time-1');
    expect(result.output).toContain('crash-1');
    expect(result.output).toContain('time-2');
    expect(result.output).not.toContain('should-not-run');
  });
});

describe('AgentProcessRunner ended early', () => {
  const claude = {
    AGENTS_PLAN: 'claude:m',
    AGENTS_IMPLEMENT: 'claude:m',
    AGENTS_REVIEW: 'claude:m',
  } as const;
  const answered = doneStream('implementation:\n- changed it\n');

  it('relaunches once in the same chat with the foreground follow-up when background work was killed', async () => {
    const { result, launches } = await start(
      'early',
      [{ chunks: [killedStream('chat-9')] }, { chunks: [answered] }],
      { resumeChatId: null, answered: (text) => text.includes('implementation:') },
      claude,
    );
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[1])).toBe(AGENT_BACKGROUND_KILLED_CONTINUE);
    expect(resumeArg(launches[1])).toBe('chat-9');
    expect(result.calls).toBe(2);
    expect(result.backgroundKilled).toBe(false);
    expect(result.responseText).toContain('implementation:');
  });

  it('relaunches only once and reports the kill when the second answer ends early too', async () => {
    const { result, launches } = await start(
      'early-twice',
      [{ chunks: [killedStream('chat-9')] }, { chunks: [killedStream('chat-9')] }, { chunks: [answered] }],
      { resumeChatId: null, answered: (text) => text.includes('implementation:') },
      claude,
    );
    expect(launches).toHaveLength(2);
    expect(result.backgroundKilled).toBe(true);
  });

  it('does not treat an answer as ended early when the launch names no sections', async () => {
    const { result, launches } = await start('early-none', [{ chunks: [killedStream('chat-9')] }], {}, claude);
    expect(launches).toHaveLength(1);
    expect(result.backgroundKilled).toBe(false);
  });

  it('starts one fresh chat with the full prompt when the CLI does not have the stored chat', async () => {
    const missing = { chunks: ['Error: chat chat-1 not found\n'], code: 1 };
    const { result, launches, session } = await start('missing-chat', [missing, { chunks: [doneStream('done')] }], {
      freshPrompt: 'the full prompt',
    });
    expect(launches).toHaveLength(2);
    expect(resumeArg(launches[0])).toBe('chat-1');
    expect(resumeArg(launches[1])).toBeNull();
    expect(promptArg(launches[1])).toContain('the full prompt');
    expect(result.exitCode).toBe(0);
    expect((await session.read())?.chatId).not.toBe('chat-1');
  });

  it('gives the instructions of the run to its fresh restart, on Claude as a file and on Cursor in the message', async () => {
    const missing = { chunks: ['Error: chat chat-1 not found\n'], code: 1 };
    const claudeRun = await start(
      'missing-chat-claude',
      [missing, { chunks: [doneStream('done')] }],
      { runtime: 'claude', instructions: 'the skill', freshPrompt: 'the full prompt' },
      { AGENTS_PLAN: 'claude:m', AGENTS_IMPLEMENT: 'claude:m', AGENTS_REVIEW: 'claude:m' },
    );
    for (const launch of claudeRun.launches) {
      const at = launch.command.indexOf('--append-system-prompt-file');
      expect(launch.command[at + 1]).toBe('/work/brief/instructions/implement.md');
      expect(at).toBeLessThan(launch.command.length - 1);
    }
    expect(claudeRun.launches).toHaveLength(2);
    // The chat it resumes holds no note of these instructions, so that launch repeats them at the head; the new chat holds them already.
    expect(promptArg(claudeRun.launches[0])).toContain('the skill');
    expect(promptArg(claudeRun.launches[1])).not.toContain('the skill');
    expect(resumeArg(claudeRun.launches[1])).toBeNull();
    const cursorRun = await start('missing-chat-cursor', [missing, { chunks: [doneStream('done')] }], {
      instructions: 'the skill',
      freshPrompt: 'the full prompt',
    });
    expect(promptArg(cursorRun.launches[1])).toBe('the skill\n\nthe full prompt');
  });

  it('does not retry a missing chat when the step gave no full prompt', async () => {
    const stored = await seededSlot();
    const { launches } = await start('missing-plain', [{ chunks: ['Error: chat chat-1 not found\n'], code: 1 }], {
      sessionFile: stored,
    });
    expect(launches).toHaveLength(1);
    expect(await stored.read()).toBeNull();
  });

  it('does not count an orphan-only resumed output as an attempt', async () => {
    const orphan = {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'b1',
      status: 'stopped',
      summary: 'Orphaned by a previous Claude Code process exit',
    };
    const { result, launches } = await start(
      'orphan',
      [{ chunks: [`${JSON.stringify(orphan)}\n${doneStream('')}`] }, { chunks: [answered] }],
      { resumeChatId: 'chat-1', answered: (text) => text.includes('implementation:') },
      { ...claude, MAX_LAUNCHES: 1 },
    );
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[1])).toBe(AGENT_BACKGROUND_KILLED_CONTINUE);
    expect(resumeArg(launches[1])).toBe('chat-1');
    expect(result.responseText).toContain('implementation:');
  });

  const note = { type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'stopped' };
  it.each([
    [
      'the 2.1.319 wording',
      { ...note, summary: "Background shell command didn't finish before the previous session ended" },
    ],
    ['no summary', note],
    ['a killed status', { ...note, status: 'killed' }],
    ['a task_updated entry', { type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'stopped' } }],
    [
      'a background_tasks_changed entry',
      { type: 'system', subtype: 'background_tasks_changed', tasks: [{ id: 'b1', status: 'stopped' }] },
    ],
  ])('does not count an orphan-only resumed output as an attempt: %s', async (_label, event) => {
    const { result, launches } = await start(
      'orphan-variant',
      [{ chunks: [`${chatStream('chat-1')}${JSON.stringify(event)}\n${doneStream('')}`] }, { chunks: [answered] }],
      { resumeChatId: 'chat-1', answered: (text) => text.includes('implementation:') },
      { ...claude, MAX_LAUNCHES: 1 },
    );
    expect(launches).toHaveLength(2);
    expect(promptArg(launches[1])).toBe(AGENT_BACKGROUND_KILLED_CONTINUE);
    expect(resumeArg(launches[1])).toBe('chat-1');
    expect(result.responseText).toContain('implementation:');
  });

  it('does not treat a resumed output with assistant text as orphan-only', async () => {
    const talk = { type: 'assistant', message: { content: [{ type: 'text', text: 'working on it' }] } };
    const { result, launches } = await start(
      'orphan-text',
      [{ chunks: [`${JSON.stringify(note)}\n${JSON.stringify(talk)}\n${doneStream('working on it')}`] }],
      { resumeChatId: 'chat-1' },
      { ...claude, MAX_LAUNCHES: 1 },
    );
    expect(launches).toHaveLength(1);
    expect(result.orphanOnly).toBe(false);
  });

  it.each([
    ['a running notification', { ...note, status: 'running' }],
    [
      'an assistant line before an empty result',
      { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
    ],
  ])('does not treat %s as orphan-only', async (_label, event) => {
    const { launches } = await start(
      'orphan-other',
      [{ chunks: [`${JSON.stringify(note)}\n${JSON.stringify(event)}\n${doneStream('')}`] }],
      { resumeChatId: 'chat-1' },
      { ...claude, MAX_LAUNCHES: 1 },
    );
    expect(launches).toHaveLength(1);
  });

  it.each([null, 'chat-1'])('writes the hook files into the state directory for resume %s', async (resumeChatId) => {
    const { root } = await start('home', [{ chunks: [answered] }], { resumeChatId }, claude);
    const state = agentStateDir(root, 'run1', sessionHome('implement'));
    expect(existsSync(join(state, '.claude', 'settings.json'))).toBe(true);
    expect(existsSync(join(state, '.claude', 'deny-background.sh'))).toBe(true);
  });
});

function killedStream(chatId: string): string {
  const killed = { type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'killed', summary: 'tests' };
  const talk = { type: 'assistant', message: { content: [{ type: 'text', text: "I'll report when it ends" }] } };
  return `${chatStream(chatId)}${JSON.stringify(talk)}\n${doneStream("I'll report when it ends")}${JSON.stringify(killed)}\n`;
}

/** The slot of a step that already holds the chat the specs resume. */
async function seededSlot(): Promise<SessionSlot> {
  const slot = sessionSlot(memoryAgentSteps(), { runKey: 'run1', chatKey: 'run1', home: 'plan', runtime: 'cursor' });
  await slot.save({ chatId: 'chat-1', resumed: true, completed: true, killReason: null });
  return slot;
}

function promptArg(launch: SandboxLaunch | undefined): string {
  const command = launch?.command ?? [];
  return command[command.length - 1] ?? '';
}

function resumeArg(launch: SandboxLaunch | undefined): string | null {
  const command = launch?.command ?? [];
  const at = command.indexOf('--resume');
  return at < 0 ? null : (command[at + 1] ?? null);
}

function chatStream(chatId: string | null, note?: string): string {
  const noteLine = note ? `${JSON.stringify({ type: 'thinking', text: note })}\n` : '';
  const idLine = chatId ? `${JSON.stringify({ session_id: chatId })}\n` : '';
  return `${noteLine}${idLine}` || `${JSON.stringify({ type: 'thinking', text: 'partial' })}\n`;
}

function doneStream(text: string): string {
  return `${JSON.stringify({ type: 'result', result: text })}\n`;
}
