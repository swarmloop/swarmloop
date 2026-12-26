import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import type { SessionSlot } from '../../../agent/run/input';
import { once } from 'events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AgentLaunch } from '../../../agent/launch/launch';
import { AgentProcessRunner } from '../../../agent/run/runner';
import { RunStop } from '../../../agent/run/stop';
import type { Agent } from '../../../config/agents/agents';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { StepEventDraft } from '../../../contract/steps/step-events';
import { SAMPLE_MS } from '../../../core/runtime/awake-time';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { runInStepScope } from '../../../core/output/step-event-scope';
import type { RunEntity } from '../../../history/entities';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { imagesDir } from '../../../history/files/run-paths';
import type { VisitDraft } from '../../../history/visits/visit';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import { AgentLauncher } from './agent-launcher';
import { recordedEvents, spawnedChildren, type Child } from './agent-launcher.spec-helpers';
import { pricedModels } from '../../../agent/models/stored-models.spec-helpers';
import { LimitFailover } from '../limits/limit-failover';
import { LaunchLanguage } from '../prompts/launch-language';
import { AGENT_FOREGROUND_RULE, agentLanguageRule } from '../prompts/skill-prompt';

/** Prices come from the stored table: a launch makes no network call, and a launch that fetched a price page would fail here. */
let fetchSpy: jest.SpyInstance;
beforeEach(() => {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

const CHAT = JSON.stringify({ session_id: 'chat-9' });
const THINKING = JSON.stringify({ type: 'thinking', text: 'working' });

function toolStarted(command: string): string {
  return JSON.stringify({
    type: 'tool_call',
    subtype: 'started',
    tool_call: { shellToolCall: { args: { command } } },
  });
}

function toolCompleted(): string {
  return JSON.stringify({
    type: 'tool_call',
    subtype: 'completed',
    tool_call: { shellToolCall: { result: { success: {} } } },
  });
}

describe('AgentLauncher relaunch', () => {
  const FIRST_COMMAND = 'sleep 100';
  const SECOND_COMMAND = 'npm test';

  /** Runs a launcher over two children. `first` leaves the first launch mid-tool and ends it. */
  async function relaunch(first: (child: Child, clock: FakeClock) => Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const clock = new FakeClock();
    const { children, spawn, nth } = spawnedChildren();
    let sampled!: () => void;
    const firstSample = new Promise<void>((resolve) => (sampled = resolve));
    const stats = jest.fn(async () => {
      sampled();
      return { cpuPercent: 0, rssBytes: 0 };
    });
    const sandbox = {
      assertReady: jest.fn().mockResolvedValue(undefined),
      spawn,
      stats,
      kill: jest.fn().mockResolvedValue(undefined),
    } as unknown as SandboxService;
    const config = new AppConfig(
      testEnv({ CURSOR_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', AGENTS_IMPLEMENT: 'cursor:m', SWARMLOOP_ROOT: root }),
    );
    const runner = new AgentProcessRunner(config, clock, sandbox, new RunStop(), pricedModels(clock).stored);
    const launcher = new AgentLauncher(runner, new RunStop(), memoryAgentSteps());
    const run = { id: 1, runtime: 'cursor', agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' } as RunEntity;
    const { events, sink, next } = recordedEvents();
    const scope = { runId: 1, attemptId: 'attempt-1', step: 'implement' as const, root, clock, sink };
    const tools = (): string[] => events.flatMap((event) => (event.kind === 'agent.tool' ? [event.target] : []));
    const running = runInStepScope(scope, () =>
      launcher.launch({
        root,
        run,
        key: 'run1',
        step: 'implement',
        mode: 'agent',
        tools: 'write',
        runtime: 'cursor',
        model: 'm',
        timeLimitMs: 20_000,
        prompt: 'go',
        workspace: root,
        mounts: [{ hostPath: root, containerPath: '/work/demo' }],
      }),
    );
    await nth(1);
    // The first sample comes when the runner reads the stream live, so the chunks below are not replayed in one go.
    await firstSample;
    children[0].stdout.write(`${CHAT}\n${toolStarted(FIRST_COMMAND)}\n`);
    await first(children[0], clock);
    await nth(2);
    clock.advance(1_000);
    children[1].stdout.write(`${toolStarted(SECOND_COMMAND)}\n${toolCompleted()}\n`);
    // The second launch is still running: its tool must already be in the log.
    const live = await next((event) => event.kind === 'agent.tool' && event.target === SECOND_COMMAND);
    children[1].stdout.write(`${JSON.stringify({ type: 'result', result: 'done' })}\n`);
    children[1].exit(0);
    await running;
    return { live, tools: tools(), clock };
  }

  it('records the tool calls of a launch relaunched after a time kill while it runs', async () => {
    const { live, tools, clock } = await relaunch(async (child, clock) => {
      // Awake samples, each shorter than a suspension, until the 20 s limit is used.
      for (let second = 0; second < 2; second += 1) {
        clock.advance(10_000);
        const delivered = once(child.stdout, 'data');
        child.stdout.write(`${THINKING}\n`);
        await delivered;
      }
    });
    expect(tools).toEqual([FIRST_COMMAND, SECOND_COMMAND]);
    expect(live?.occurredAt).toBe(clock.iso());
  });

  it('records the tool calls of a launch relaunched after a crash while it runs', async () => {
    const { live, tools, clock } = await relaunch((child) => {
      child.exit(1);
      return Promise.resolve();
    });
    expect(tools).toEqual([FIRST_COMMAND, SECOND_COMMAND]);
    expect(live?.occurredAt).toBe(clock.iso());
  });
});

function failedShell(command: string, stdout: string): string {
  return [
    toolStarted(command),
    JSON.stringify({
      type: 'tool_call',
      subtype: 'completed',
      tool_call: { shellToolCall: { result: { success: { exitCode: 1, stdout } } } },
    }),
  ].join('\n');
}

describe('AgentLauncher loop', () => {
  async function loop() {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-loop-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const clock = new FakeClock();
    const { children, spawn, nth } = spawnedChildren();
    const sandbox = {
      assertReady: jest.fn().mockResolvedValue(undefined),
      spawn,
      stats: jest.fn().mockResolvedValue({ cpuPercent: 0, rssBytes: 0 }),
      kill: jest.fn().mockResolvedValue(undefined),
    } as unknown as SandboxService;
    const config = new AppConfig(
      testEnv({ CURSOR_API_KEY: 'k', AGENTS_IMPLEMENT: 'cursor:m', SWARMLOOP_ROOT: root, LOOP_REPEAT: 2 }),
    );
    const runner = new AgentProcessRunner(config, clock, sandbox, new RunStop(), pricedModels(clock).stored);
    const launcher = new AgentLauncher(runner, new RunStop(), memoryAgentSteps(), undefined, config);
    const run = { id: 1, runtime: 'cursor', agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' } as RunEntity;
    const { events, sink } = recordedEvents();
    const scope = { runId: 1, attemptId: 'attempt-1', step: 'implement' as const, root, clock, sink };
    const running = runInStepScope(scope, () =>
      launcher.launch({
        root,
        run,
        key: 'run1',
        step: 'implement',
        mode: 'agent',
        tools: 'write',
        runtime: 'cursor',
        model: 'm',
        timeLimitMs: 20_000,
        prompt: 'go',
        workspace: root,
        mounts: [{ hostPath: root, containerPath: '/work/demo' }],
      }),
    );
    const hints = (): StepEventDraft[] => events.filter((event) => event.kind === 'agent.loop_hint');
    return { children, spawn, nth, running, hints, events };
  }

  it('hints once into the same chat, then ends the step when the agent keeps repeating the command', async () => {
    const { children, spawn, nth, running, hints, events } = await loop();
    await nth(1);
    const failing = failedShell('npm test 2>&1 | tail -n 5', 'Cannot find module x\nmore');
    children[0].stdout.write(`${CHAT}\n${failing}\n${failing}\n`);

    await nth(2);
    expect(hints()).toMatchObject([{ command: 'npm test', errorLine: 'Cannot find module x', count: 2 }]);
    expect(JSON.stringify(spawn.mock.calls[1])).toContain('chat-9');

    children[1].stdout.write(`${failing}\n${failing}\n`);
    const result = await running;

    expect(result.killReason).toBe('loop');
    expect(children).toHaveLength(2);
    expect(hints().map((event) => event.kind === 'agent.loop_hint' && event.ended)).toEqual([undefined, true]);
    expect(hints()[1]).toMatchObject({ command: 'npm test', count: 4 });
    expect(events.some((event) => event.kind === 'agent.finished' && event.killReason === 'loop')).toBe(true);
  });
});

describe('AgentLauncher host sleep', () => {
  async function launched() {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-sleep-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const clock = new FakeClock();
    const { children, spawn, nth } = spawnedChildren();
    const sandbox = {
      assertReady: jest.fn().mockResolvedValue(undefined),
      spawn,
      stats: jest.fn().mockResolvedValue({ cpuPercent: 0, rssBytes: 0 }),
      kill: jest.fn().mockResolvedValue(undefined),
    } as unknown as SandboxService;
    const config = new AppConfig(testEnv({ CURSOR_API_KEY: 'k', AGENTS_IMPLEMENT: 'cursor:m', SWARMLOOP_ROOT: root }));
    const runner = new AgentProcessRunner(config, clock, sandbox, new RunStop(), pricedModels(clock).stored);
    const launcher = new AgentLauncher(runner, new RunStop(), memoryAgentSteps());
    const run = { id: 1, runtime: 'cursor', agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' } as RunEntity;
    const { events, sink, next } = recordedEvents();
    const scope = { runId: 1, attemptId: 'attempt-1', step: 'implement' as const, root, clock, sink };
    const running = runInStepScope(scope, () =>
      launcher.launch({
        root,
        run,
        key: 'run1',
        step: 'implement',
        mode: 'agent',
        tools: 'write',
        runtime: 'cursor',
        model: 'm',
        timeLimitMs: 20_000,
        prompt: 'go',
        workspace: root,
        mounts: [{ hostPath: root, containerPath: '/work/demo' }],
      }),
    );
    return { children, nth, next, running, events, clock };
  }

  it('stores no host suspension and does not kill a launch whose clock jumps 40 minutes between two samples', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const { children, nth, next, running, events, clock } = await launched();
      await nth(1);
      children[0].stdout.write(`${CHAT}\n${THINKING}\n`);
      await next((event) => event.kind === 'agent.launched');
      clock.advance(SAMPLE_MS);
      jest.advanceTimersByTime(SAMPLE_MS);
      clock.advance(40 * 60_000);
      jest.advanceTimersByTime(SAMPLE_MS);
      children[0].stdout.write(`${THINKING}\n${JSON.stringify({ type: 'result', result: 'done' })}\n`);
      children[0].exit(0);
      const result = await running;

      expect(events.some((event) => event.kind === ('host.suspended' as string))).toBe(false);
      expect(result.killReason).toBeNull();
      expect(events.find((event) => event.kind === 'agent.finished')).toMatchObject({ killReason: null });
      expect(children).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('AgentLauncher effort', () => {
  async function launched(extra: object) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-effort-'));
    const runner = {
      run: jest.fn().mockResolvedValue({
        responseText: 'ok',
        chatId: null,
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
        killReason: null,
        exitCode: 0,
        resumed: false,
        calls: 1,
        samples: [],
        durationMs: 0,
        startedAt: '',
        finishedAt: '',
      }),
    };
    const events: StepEventDraft[] = [];
    const scope = {
      runId: 1,
      attemptId: 'attempt-1',
      step: 'implement' as const,
      root,
      clock: new FakeClock(),
      sink: (event: StepEventDraft) => {
        events.push(event);
        return Promise.resolve();
      },
    };
    const launcher = new AgentLauncher(runner as never, new RunStop(), memoryAgentSteps());
    await runInStepScope(scope, () =>
      launcher.launch({
        root,
        run: { agentCalls: 0, spentUsd: 0 } as never,
        key: 'run',
        step: 'implement',
        mode: 'agent',
        tools: 'write',
        runtime: 'codex',
        model: 'm-codex',
        timeLimitMs: 1,
        prompt: 'prompt',
        workspace: root,
        mounts: [],
        ...extra,
      }),
    );
    return { input: runner.run.mock.calls[0][0], events };
  }

  it('runs a capped agent at the level it got and says what was wanted', async () => {
    const { input, events } = await launched({ effort: 'xhigh', effortNote: 'capped:max' });

    expect(input.effort).toBe('xhigh');
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'agent.effort_capped',
        text: 'm-codex supports up to xhigh; ran at xhigh instead of max.',
      }),
    );
  });

  it('launches an agent without an effort with no effort in the input and no event', async () => {
    const { input, events } = await launched({});

    expect('effort' in input).toBe(false);
    expect(events.some((event) => event.kind === 'agent.effort_capped')).toBe(false);
  });

  it('records no cap event for an effort an epic raised', async () => {
    const { input, events } = await launched({ effort: 'xhigh', effortNote: 'epic' });

    expect(input.effort).toBe('xhigh');
    expect(events.some((event) => event.kind === 'agent.effort_capped')).toBe(false);
  });
});

describe('AgentLauncher for an owner that is not a run', () => {
  const ran = { chatId: null, tokensIn: 3, tokensOut: 4, usd: 0.5, calls: 1, exitCode: 0, resumed: false, samples: [] };
  const limited = { ...ran, responseText: 'limit', limit: { window: '5-hour' } };

  function setup(answers: object[], cooling: string[] = []) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-owner-'));
    const run = jest.fn();
    for (const answer of answers) run.mockResolvedValueOnce(answer);
    const recorded: VisitDraft[] = [];
    const finishVisit = jest.fn();
    const failover = new LimitFailover(
      new AppConfig(testEnv()),
      new FakeClock(),
      {
        cooling: async () => new Set(cooling),
        set: async (key: { runtime: string }) => {
          cooling.push(key.runtime);
        },
        earliest: async () => ({ until: 0, resumeAt: Date.UTC(2026, 0, 1, 1) }),
      } as never,
      { finishVisit } as never,
    );
    const launcher = new AgentLauncher({ run } as never, new RunStop(), memoryAgentSteps(), failover);
    const owner = {
      id: 7,
      agentCalls: 0,
      spentUsd: 1,
      activeAttempt: null,
      roleAgents: [
        { runtime: 'claude', model: 'm-claude' },
        { runtime: 'codex', model: 'm-codex' },
      ] as Agent[],
      recordLimit: async (visit: VisitDraft) => {
        recorded.push(visit);
      },
    };
    const launch = () =>
      launcher.launch({
        root,
        run: owner,
        login: 'ada',
        key: 'turn-1',
        step: 'backlog-plan',
        mode: 'plan',
        tools: 'plan',
        runtime: 'claude',
        model: 'm-claude',
        timeLimitMs: 1,
        prompt: 'plan the backlog',
        workspace: root,
        mounts: [],
        failover: true,
      });
    return { run, launch, recorded, finishVisit, owner };
  }

  it('launches with the login and the kept owner spend, counts the calls on the owner and leaves its spend copy alone', async () => {
    const { run, launch, owner } = setup([{ ...ran, responseText: 'done' }]);
    await launch();
    expect(run.mock.calls[0][0]).toMatchObject({ login: 'ada', spentUsd: 1, attemptId: '' });
    expect(owner).toMatchObject({ agentCalls: 1, spentUsd: 1 });
  });

  it('moves to the next agent of its own list on a limit and records the limited visit through the owner', async () => {
    const { run, launch, recorded, finishVisit } = setup([limited, { ...ran, responseText: 'done' }]);
    const result = await launch();
    expect(run.mock.calls.map((call) => call[0].runtime)).toEqual(['claude', 'codex']);
    expect(result.agent).toEqual({ runtime: 'codex', model: 'm-codex' });
    expect(recorded).toEqual([expect.objectContaining({ runtime: 'claude', status: 'interrupted' })]);
    expect(finishVisit).not.toHaveBeenCalled();
  });

  it('throws the usage limit with the time of the next try when every agent of its list is limited', async () => {
    const { run, launch, recorded } = setup([limited, limited]);
    await expect(launch()).rejects.toMatchObject({
      name: 'RuntimeLimit',
      resumesAt: new Date(Date.UTC(2026, 0, 1, 1)).toISOString(),
    });
    expect(run.mock.calls.map((call) => call[0].runtime)).toEqual(['claude', 'codex']);
    expect(recorded).toHaveLength(2);
  });
});

describe('AgentLauncher language rule', () => {
  const ran = { chatId: null, tokensIn: 0, tokensOut: 0, usd: 0, calls: 1, exitCode: 0, resumed: false, samples: [] };

  async function launched(
    language: LaunchLanguage | undefined,
    login: string,
    instructionsFor?: (runtime: RuntimeName) => string,
  ) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-language-'));
    const run = jest.fn().mockResolvedValue(ran);
    await new AgentLauncher(
      { run } as never,
      new RunStop(),
      memoryAgentSteps(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      language,
    ).launch({
      root,
      run: { id: 7, agentCalls: 0, spentUsd: 0, activeAttempt: null },
      login,
      key: 'turn-1',
      step: 'backlog-plan',
      mode: 'plan',
      tools: 'plan',
      runtime: 'claude',
      model: 'm',
      timeLimitMs: 1,
      prompt: 'plan the backlog',
      freshPrompt: 'plan the backlog again',
      instructionsFor,
      workspace: root,
      mounts: [],
    });
    return run.mock.calls[0][0] as { prompt: string; freshPrompt: string; instructions: string };
  }

  it("starts the instructions with the rule of the login's language, then the foreground rule, and leaves the prompts alone", async () => {
    const settings = { read: async (login: string) => (login === 'ada' ? { language: 'uk' } : null) };
    const input = await launched(new LaunchLanguage(settings as never, {} as never), 'ada');
    expect(input.instructions).toBe(`${agentLanguageRule('uk')}\n${AGENT_FOREGROUND_RULE}`);
    expect(input.prompt).toBe('plan the backlog');
    expect(input.freshPrompt).toBe('plan the backlog again');
  });

  it('starts with the English sentence when there is no language service', async () => {
    const input = await launched(undefined, 'ada');
    expect(input.instructions).toBe(`${agentLanguageRule()}\n${AGENT_FOREGROUND_RULE}`);
  });

  it("puts the role's instructions for the runtime of the launch after the two rules", async () => {
    const input = await launched(undefined, 'ada', (runtime) => `skill for ${runtime}`);
    expect(input.instructions).toBe(`${agentLanguageRule()}\n${AGENT_FOREGROUND_RULE}\n\nskill for claude`);
    expect(input.prompt).toBe('plan the backlog');
  });
});

describe('AgentLaunch credential of a launch', () => {
  function launchWith(login?: string | null) {
    const runtimeCredential = jest.fn(async (_runtime: string, who: string | null) => ({
      name: 'KEY',
      value: 'secret',
      owner: who,
    }));
    const findRun = jest.fn(async () => ({ startedBy: 'grace', parentRunId: null }));
    const launch = new AgentLaunch(
      new AppConfig(testEnv()),
      new FakeClock(),
      {} as never,
      new RunStop(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      { runtimeCredential } as never,
      { findRun, startedByOf: async () => new Map() } as never,
    );
    return { found: launch.credentialOf('run-1', 'claude', login), runtimeCredential, findRun };
  }

  it('uses the credential of the given login without looking up a run', async () => {
    const { found, runtimeCredential, findRun } = launchWith('ada');
    expect(await found).toMatchObject({ owner: 'ada' });
    expect(runtimeCredential).toHaveBeenCalledWith('claude', 'ada');
    expect(findRun).not.toHaveBeenCalled();
  });

  it('resolves the starter of the run without a login, as before', async () => {
    const { found, runtimeCredential } = launchWith();
    expect(await found).toMatchObject({ owner: 'grace' });
    expect(runtimeCredential).toHaveBeenCalledWith('claude', 'grace');
  });
});

describe('AgentLauncher log folder', () => {
  async function promptSent(prompt: string): Promise<string> {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-logs-'));
    const sent: string[] = [];
    const runner = {
      run: (options: { prompt: string }) => {
        sent.push(options.prompt);
        return Promise.resolve({
          chatId: null,
          resumed: false,
          killReason: null,
          tokensIn: 0,
          tokensOut: 0,
          usd: 0,
          calls: 1,
        });
      },
    } as unknown as AgentProcessRunner;
    const launcher = new AgentLauncher(runner, new RunStop(), memoryAgentSteps());
    const run = { id: 1, runtime: 'cursor', agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' } as RunEntity;
    await launcher.launch({
      root,
      run,
      key: 'run1',
      step: 'implement',
      mode: 'agent',
      tools: 'write',
      runtime: 'cursor',
      model: 'm',
      timeLimitMs: 20_000,
      prompt,
      workspace: root,
      mounts: [{ hostPath: root, containerPath: '/work/demo' }],
    });
    return sent[0];
  }

  it('allows the log folder in a prompt that names a cut log, and in no other prompt', async () => {
    const block = 'The only working directory is /work/demo (demo). It has no source files.';
    const stay = 'Do not look outside it. Do not open .git.';
    const cut = await promptSent(
      [block, stay, '', 'Check output cut. The whole log is /work/logs/checks-log.txt.'].join('\n'),
    );
    expect(cut).toContain(
      `${block}\nAlso read, and nothing else outside: /work/logs/ (the full logs of cut check and pipeline output).\n${stay}`,
    );
    const plain = await promptSent([block, stay, '', 'Nothing was cut.'].join('\n'));
    expect(plain).not.toContain('Also read');
  });
});

describe('AgentLauncher epic files', () => {
  async function launched(parentRunId: number | null) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-epic-'));
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
    const files = new AttachmentStore(config, new FakeClock());
    const spec = await files.stage('spec.md', Buffer.from('spec'));
    await files.claim('EPIC-1', [spec.id]);
    mkdirSync(join(imagesDir(config, 'EPIC-1'), 'plan', '1'), { recursive: true });
    writeFileSync(join(imagesDir(config, 'EPIC-1'), 'plan', '1', 'backlog.png'), 'x');
    const sent: { prompt: string; epicKeys?: string[] }[] = [];
    const runner = {
      run: (options: { prompt: string; epicKeys?: string[] }) => {
        sent.push(options);
        return Promise.resolve({
          chatId: null,
          resumed: false,
          killReason: null,
          tokensIn: 0,
          tokensOut: 0,
          usd: 0,
          calls: 1,
        });
      },
    } as unknown as AgentProcessRunner;
    const runs = { findById: async (id: number) => (id === 1 ? { id: 1, key: 'EPIC-1', parentRunId: null } : null) };
    const launcher = new AgentLauncher(
      runner,
      new RunStop(),
      memoryAgentSteps(),
      undefined,
      config,
      files,
      undefined,
      undefined,
      runs as never,
    );
    await launcher.launch({
      root,
      run: { id: 2, parentRunId, agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' },
      key: 'part-1',
      step: 'implement',
      mode: 'agent',
      tools: 'write',
      runtime: 'cursor',
      model: 'm',
      timeLimitMs: 20_000,
      prompt: 'build the screen',
      workspace: root,
      mounts: [{ hostPath: root, containerPath: '/work/demo' }],
    });
    return sent[0];
  }

  it('gives a part the key of its epic and says where the epic files and pictures are', async () => {
    const input = await launched(1);
    expect(input.epicKeys).toEqual(['EPIC-1']);
    expect(input.prompt).toContain('- /work/brief/epics/EPIC-1/attachments/spec.md');
    expect(input.prompt).toContain('- /work/brief/epics/EPIC-1/images/');
  });

  it('gives a run that is not a part no epic and its prompt as before', async () => {
    const input = await launched(null);
    expect(input.epicKeys).toEqual([]);
    expect(input.prompt).not.toContain('Attachments:');
    expect(input.prompt).not.toContain('/work/brief/epics');
  });
});

describe('AgentLauncher chat key', () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-chatkey-'));
    const begun: { key: string }[] = [];
    const run = jest.fn(
      async (input: {
        sessionFile: SessionSlot;
        runtime: string;
        resumeChatId: string | null;
        runKey: string;
        chatKey?: string;
      }) => {
        mkdirSync(join(root, 'data', 'runs', 'chat-a', 'agent-state', 'implement'), { recursive: true });
        await input.sessionFile.save({ chatId: 'chat-9', resumed: true, completed: true, killReason: null });
        return {
          responseText: 'ok',
          chatId: 'chat-9',
          tokensIn: 0,
          tokensOut: 0,
          usd: 0,
          killReason: null,
          exitCode: 0,
          resumed: false,
          calls: 1,
          samples: [],
          durationMs: 0,
          startedAt: '',
          finishedAt: '',
        };
      },
    );
    const launcher = new AgentLauncher(
      { run } as never,
      new RunStop(),
      memoryAgentSteps(),
      undefined,
      undefined,
      undefined,
      {
        begin: async (request: { key: string }) => {
          begun.push({ key: request.key });
          return undefined;
        },
      } as never,
    );
    const launch = (key: string, patch: object = {}) =>
      launcher.launch({
        root,
        run: { agentCalls: 0, spentUsd: 0 } as never,
        key,
        step: 'implement',
        mode: 'agent',
        tools: 'write',
        runtime: 'claude',
        model: 'm',
        timeLimitMs: 1,
        prompt: 'prompt',
        workspace: root,
        mounts: [],
        ...patch,
      });
    return { run, launch, begun };
  }

  it('resumes the chat a second launch names, while the call rows keep their own keys', async () => {
    const { run, launch, begun } = setup();
    await launch('turn-1', { chatKey: 'chat-a' });
    await launch('turn-2', { chatKey: 'chat-a' });
    expect(run.mock.calls.map((call) => call[0].resumeChatId)).toEqual([null, 'chat-9']);
    expect(run.mock.calls.map((call) => [call[0].runKey, call[0].chatKey])).toEqual([
      ['turn-1', 'chat-a'],
      ['turn-2', 'chat-a'],
    ]);
    expect(begun.map((call) => call.key)).toEqual(['turn-1', 'turn-2']);
  });

  it('starts a new chat for launches without a chat key', async () => {
    const { run, launch } = setup();
    await launch('turn-1');
    await launch('turn-2');
    expect(run.mock.calls.map((call) => call[0].resumeChatId)).toEqual([null, null]);
  });
});

describe('AgentLauncher events of a reviewer', () => {
  it('stores the launch and its end under the reviewer step, not under the step that runs the review', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-reviewer-'));
    const ran = { chatId: null, tokensIn: 1, tokensOut: 1, usd: 0, calls: 1, exitCode: 0, resumed: false, samples: [] };
    const launcher = new AgentLauncher(
      { run: jest.fn().mockResolvedValue({ ...ran, responseText: 'done' }) } as never,
      new RunStop(),
      memoryAgentSteps(),
    );
    const run = { id: 1, runtime: 'claude', agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' } as RunEntity;
    const { events, sink } = recordedEvents();
    const scope = {
      runId: 1,
      attemptId: 'attempt-1',
      step: 'code-review' as const,
      root,
      clock: new FakeClock(),
      sink,
    };
    await runInStepScope(scope, () =>
      launcher.launch({
        root,
        run,
        key: 'run1',
        step: 'code-review-code',
        mode: 'agent',
        tools: 'read',
        runtime: 'claude',
        model: 'm',
        timeLimitMs: 1,
        prompt: 'review',
        workspace: root,
        mounts: [],
      }),
    );
    expect(events.map(({ kind }) => kind)).toEqual(expect.arrayContaining(['agent.launched', 'agent.finished']));
    expect(new Set(events.map(({ step, attemptId }) => `${step} ${attemptId}`))).toEqual(
      new Set(['code-review-code attempt-1']),
    );
  });
});
