import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { EventEmitter } from 'events';
import { join } from 'path';
import { PassThrough } from 'stream';
import { parseAgentList } from '../../config/agents/agents';
import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import type { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { AppConfig, type SwarmloopEnv } from '../../config/env/env';
import { SystemClock } from '../../core/clock';
import { testEnv } from '../../config/env/env.spec-helpers';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { AgentProcessRunner, type AgentRunInput } from './runner';
import { RunStop } from './stop';

export function fakeChild(chunks: string[], code: number): EventEmitter {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = new EventEmitter();
  for (const chunk of chunks) {
    stdout.write(chunk);
  }
  const on = child.on.bind(child);
  child.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
    const returned = on(event, listener);
    if (event === 'close') {
      setImmediate(() => child.emit('close', code));
    }
    return returned;
  }) as typeof child.on;
  return Object.assign(child, { stdout, stderr, containerName: 'box', kill: () => true });
}

/** A CLI that goes on running after its output: it closes only when it is killed. */
export function runningChild(chunks: string[]): EventEmitter {
  const stdout = new PassThrough();
  const child = new EventEmitter();
  for (const chunk of chunks) {
    stdout.write(chunk);
  }
  let closed = false;
  const kill = (): boolean => {
    if (!closed) {
      closed = true;
      setImmediate(() => child.emit('close', 143));
    }
    return true;
  };
  return Object.assign(child, { stdout, stderr: new PassThrough(), containerName: 'box', kill });
}

export function sandbox(spawn: jest.Mock): SandboxService {
  return {
    assertReady: jest.fn().mockResolvedValue(undefined),
    spawn,
    stats: jest.fn().mockResolvedValue({ cpuPercent: 0, rssBytes: 0 }),
    kill: jest.fn().mockResolvedValue(undefined),
  } as unknown as SandboxService;
}

export function input(root: string, outputFile: string, patch: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    prompt: 'follow up',
    workspace: root,
    outputFile,
    sessionFile: join(root, 'data', 'run1-plan-session.json'),
    runtime: 'cursor',
    model: 'm',
    agentCalls: 0,
    spentUsd: 0,
    resumeChatId: 'chat-1',
    runKey: 'run1',
    step: 'implement',
    attemptId: 'attempt-1',
    mounts: [{ hostPath: root, containerPath: '/work/demo' }],
    mode: 'agent',
    tools: 'write',
    timeLimitMs: 60_000,
    ...patch,
  };
}

export function config(root: string, patch: Partial<SwarmloopEnv> = {}): AppConfig {
  return new AppConfig(
    testEnv({
      CURSOR_API_KEY: 'test-key',
      ANTHROPIC_API_KEY: 'test-key',
      MAX_RUN_USD: 25,
      AGENTS_PLAN: 'cursor:m',
      AGENTS_IMPLEMENT: 'cursor:m',
      AGENTS_REVIEW: 'cursor:m',
      SWARMLOOP_ROOT: root,
      ...patch,
    }),
  );
}

export function writePriceCache(root: string): void {
  for (const runtime of ['cursor', 'claude', 'codex']) {
    writeFileSync(
      join(root, 'data', `price-cache-${runtime}.json`),
      `${JSON.stringify({
        fetchedAt: new Date().toISOString(),
        prices: {
          m: {
            inputPerMillion: 1,
            outputPerMillion: 1,
            cacheReadPerMillion: 0,
            cacheWritePerMillion: 0,
            cacheWrite5mPerMillion: null,
            cacheWrite1hPerMillion: null,
          },
        },
      })}\n`,
    );
  }
}

export async function start(
  label: string,
  steps: { chunks: string[]; code?: number; advance?: number; memoryCapBytes?: number; running?: boolean }[],
  patch: Partial<AgentRunInput> = {},
  env: Partial<SwarmloopEnv> = {},
  stop = new RunStop(),
  people?: { credentials: PersonalCredentials; settings: UserSettingRepository },
): Promise<{
  result: Awaited<ReturnType<AgentProcessRunner['run']>>;
  launches: SandboxLaunch[];
  outputFile: string;
  root: string;
}> {
  const root = await mkdtemp(join(tmpdir(), `swarmloop-agent-${label}-`));
  const outputFile = join(root, 'data', 'run1-implement-output.txt');
  mkdirSync(join(root, 'data'), { recursive: true });
  writePriceCache(root);
  const pending = [...steps];
  let now = Date.now();
  const clock = steps.some((step) => step.advance) ? jest.spyOn(Date, 'now').mockImplementation(() => now) : null;
  const launches: SandboxLaunch[] = [];
  const spawn = jest.fn<Promise<EventEmitter>, [SandboxLaunch]>((launch) => {
    launches.push(launch);
    const next = pending.shift();
    if (!next) {
      return Promise.reject(new Error('unexpected spawn'));
    }
    now += next.advance ?? 0;
    const child = next.running ? runningChild(next.chunks) : fakeChild(next.chunks, next.code ?? 0);
    return Promise.resolve(Object.assign(child, { memoryCapBytes: next.memoryCapBytes }));
  });
  const runner = new AgentProcessRunner(
    config(root, env),
    new SystemClock(),
    sandbox(spawn),
    stop,
    undefined,
    people?.credentials,
    undefined,
    people?.settings,
  );
  try {
    const runtime = env.AGENTS_IMPLEMENT
      ? parseAgentList('AGENTS_IMPLEMENT', env.AGENTS_IMPLEMENT)[0].runtime
      : 'cursor';
    const result = await runner.run(input(root, outputFile, { runtime, ...patch }));
    return { result, launches, outputFile, root };
  } finally {
    clock?.mockRestore();
  }
}

/** A docker client of a CLI that runs as PID 1: it ignores SIGTERM and closes only on SIGKILL. */
export function stubbornChild(chunks: string[]): EventEmitter {
  const stdout = new PassThrough();
  const child = new EventEmitter();
  for (const chunk of chunks) {
    stdout.write(chunk);
  }
  const kill = (signal: string): boolean => {
    if (signal === 'SIGKILL') {
      setImmediate(() => child.emit('close', 137));
    }
    return true;
  };
  return Object.assign(child, { stdout, stderr: new PassThrough(), containerName: 'box', kill });
}
