import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { heldSpawn } from '../../sandbox/containers/container-gate.spec-helpers';
import { SERVER_PAUSE_NOTE } from '../../contract/states/server-pause';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { CheckPool, ChecksStopped } from './check-pool';
import type { CheckedRepo, EnvironmentInput } from '../project/types';
import type { CheckEntry } from '../image/manifest-types';
import type { BrowserRunner } from './browser/check-run';
import { LiveHub } from '../../live/live.hub';
import { RequiredCheckFailed } from '../project/environments';

// The folder work is real file I/O, which these specs' counted turns of the event loop do not wait for.
jest.mock('../../sandbox/mounts/run-tmp', () => ({
  runTmpDir: (root: string, key: string, unit: string) => `${root}/worktrees/.tmp/${key}/${unit}`,
  prepareRunTmp: (path: string) => Promise.resolve({ hostPath: path, containerPath: '/tmp' }),
}));

const GB = 1024 ** 3;

function setup(options: {
  exits: (command: string, launch: SandboxLaunch, attempt: number) => number;
  /** The fixed memory cap every container of the fake sandbox carries. */
  cap?: number;
  halted?: () => boolean;
  /** The Stop intent the line reads when a command asks for a place. */
  stopped?: (key: string) => boolean;
  live?: LiveHub;
  /** The CHECKS_PARALLEL value, read each time a command asks for a place. */
  limit?: { value: number };
  /** How far the fake clock moves each time a container ends. */
  tick?: number;
  /** Wraps the fake spawn the way the real sandbox holds a container while the gate is paused. */
  gate?: ContainerGate;
  readCores?: () => Promise<{ cpus: number } | undefined>;
  /** Holds the cores of a browser check's browser, as the sandbox does. */
  holdCores?: (cores: number[]) => () => void;
  /** Keeps a command running until it resolves, so a spec orders which place frees first. */
  holdClose?: (launch: SandboxLaunch) => Promise<void> | undefined;
  /** Runs a browser check, as the environment does with the renderer. */
  browser?: BrowserRunner;
}) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-pool-'));
  const spawned: SandboxLaunch[] = [];
  const attempts = new Map<string, number>();
  const alive = { now: 0, max: 0 };
  const sandbox = {
    stats: jest.fn().mockResolvedValue({ cpuPercent: 5, rssBytes: 1024 }),
    kill: jest.fn().mockResolvedValue(undefined),
    spawn: jest.fn((launch: SandboxLaunch) => {
      spawned.push(launch);
      const command = launch.project?.shell ?? '';
      const attempt = (attempts.get(command) ?? 0) + 1;
      attempts.set(command, attempt);
      alive.now += 1;
      alive.max = Math.max(alive.max, alive.now);
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        containerName: 'swarmloop-pool',
        memoryCapBytes: options.cap ?? 4 * GB,
      });
      setImmediate(() => {
        child.stdout.write(`output of ${command} #${attempt}\n`);
        setImmediate(() => {
          void Promise.resolve(options.holdClose?.(launch)).then(() => {
            alive.now -= 1;
            clock.advance(options.tick ?? 0);
            child.emit('close', options.exits(command, launch, attempt));
          });
        });
      });
      return Promise.resolve(child);
    }),
  };
  if (options.gate) {
    const inner = sandbox.spawn;
    sandbox.spawn = jest.fn(
      heldSpawn(options.gate, inner as unknown as Parameters<typeof heldSpawn>[1]),
    ) as unknown as typeof inner;
  }
  const stored: { kind: string; body: string }[] = [];
  const documents = {
    putDocument: jest.fn((_run: RunEntity, kind: string, body: string) => {
      stored.push({ kind, body });
      return Promise.resolve();
    }),
  };
  const commands = { save: jest.fn((row: CheckCommandEntity) => Promise.resolve(row)) };
  const clock = new FakeClock();
  const logs: { key: string; step: string; command?: number; body?: string }[] = [];
  const limit = options.limit ?? { value: 2 };
  const live = options.live ?? {
    changed: () => undefined,
    log: (entry: (typeof logs)[number]) => void logs.push(entry),
  };
  const pool = new CheckPool({
    checksParallel: () => limit.value,
    readCores: options.readCores,
    holdCores: options.holdCores,
    halted: options.stopped,
    clock,
    documents,
    commands,
    live,
    browser: options.browser,
    shell: () => ({
      root,
      clock,
      sandbox: sandbox as unknown as ReturnType<ConstructorParameters<typeof CheckPool>[0]['shell']>['sandbox'],
      halted: options.halted,
      ...(options.gate ? { live } : {}),
    }),
  });
  const inputOf = (key: string, createdAt = '2026-01-01T00:00:00.000Z', fixesMain: string | null = null) =>
    ({
      run: { key, createdAt, fixesMain } as RunEntity,
      key,
      step: 'checks',
      mounts: [],
      runtime: 'codex' as const,
    }) as EnvironmentInput;
  const input = inputOf('r1');
  const repoOf = (names: string[], checks: CheckEntry[] = names): CheckedRepo => {
    const rows = names.map((name, index) => ({ commandIndex: index, command: name, name }) as CheckCommandEntity);
    return {
      mount: { hostPath: join(root, 'repo'), containerPath: '/work' },
      prepared: { launch: { image: 'img' }, record: { repo: 'repo', config: { checks } } },
      fingerprint: 'f',
      rows,
      results: [],
    } as unknown as CheckedRepo;
  };
  const checkDocuments = () => stored.filter((item) => item.kind === 'checks').map((item) => JSON.parse(item.body));
  return { pool, input, inputOf, repoOf, spawned, checkDocuments, alive, logs };
}

const killedFirst = (name: string) => (command: string, _launch: SandboxLaunch, attempt: number) =>
  command === name && attempt === 1 ? 137 : 0;

describe('CheckPool', () => {
  it('keeps queued checks on their admission reading and adopts recovered cores after they drain', async () => {
    let machine: { cpus: number } | undefined;
    let ordered = false;
    const { pool, input, repoOf, spawned, alive } = setup({
      limit: { value: 3 },
      readCores: async () => machine,
      // In the second run the command in place 1 ends only after the third has started, so place 0 frees first.
      holdClose: (launch) =>
        ordered && launch.checkPlace === 1
          ? new Promise<void>((resolve) => {
              const wait = () => (spawned.length >= 3 ? resolve() : void setImmediate(wait));
              wait();
            })
          : undefined,
      exits: () => {
        machine = { cpus: 8 };
        return 0;
      },
    });
    await pool.runAll(input, 'a1', [repoOf(['a', 'b', 'c', 'd', 'e', 'f'])]);
    expect(spawned.map((launch) => launch.cpuSlice)).toEqual(Array(6).fill(null));
    expect(alive.max).toBe(3);
    spawned.length = 0;
    alive.max = 0;
    ordered = true;
    await pool.runAll(input, 'a2', [repoOf(['g', 'h', 'i'])]);
    expect(alive.max).toBe(2);
    const slices = spawned.map((launch) => launch.cpuSlice);
    expect(slices.slice(0, 2)).toEqual([{ cores: [0, 1, 2, 3] }, { cores: [4, 5, 6, 7] }]);
    expect(slices[2]).toEqual({ cores: [0, 1, 2, 3] });
  });

  it('starts no check command while the server is paused, says so, and starts them in line order after', async () => {
    const gate = new ContainerGate();
    gate.pause();
    const { pool, input, repoOf, spawned, logs } = setup({ exits: () => 0, gate });
    const repo = repoOf(['a', 'b', 'c']);
    const running = pool.runAll(input, 'a1', [repo]);
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(spawned).toEqual([]);
    expect(logs.filter((entry) => entry.body === `${SERVER_PAUSE_NOTE}\n`).length).toBeGreaterThan(0);
    gate.resume();
    await running;
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['a', 'b', 'c']);
    expect(repo.rows.map((row) => row.status)).toEqual(['passed', 'passed', 'passed']);
  });

  it('runs a check killed by its memory cap once more under the same cap, and reports no kill when it passes', async () => {
    const { pool, input, repoOf, spawned } = setup({ exits: killedFirst('b') });
    await pool.runAll(input, 'a1', [repoOf(['a', 'b'])]);
    const second = spawned.filter((launch) => launch.project?.shell === 'b');
    expect(second).toHaveLength(2);
    expect(second[1]).toEqual(second[0]);
  });

  it('counts a pass on the retry as passed and keeps the other checks in order', async () => {
    const { pool, input, repoOf, checkDocuments } = setup({ exits: killedFirst('b') });
    const repo = repoOf(['a', 'b', 'c']);
    await pool.runAll(input, 'a1', [repo]);
    expect(repo.results.map((result) => result?.exitCode)).toEqual([0, 0, 0]);
    expect(repo.results[1]?.tail).toContain('output of b #2');
    expect(repo.rows.map((row) => row.status)).toEqual(['passed', 'passed', 'passed']);
    expect(
      checkDocuments()
        .map((document) => document.command)
        .sort(),
    ).toEqual(['a', 'b', 'c']);
    expect(checkDocuments().every((document) => !('outOfMemoryBytes' in document))).toBe(true);
  });

  it('fails the row and throws an environment error when the retry is killed again', async () => {
    const { pool, input, repoOf, checkDocuments } = setup({
      exits: (command) => (command === 'b' ? 137 : 0),
      cap: 6 * GB,
    });
    const repo = repoOf(['a', 'b', 'c']);
    const error = await pool.runAll(input, 'a1', [repo]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SwarmloopError);
    expect(error).not.toBeInstanceOf(RequiredCheckFailed);
    expect(error).toMatchObject({
      category: 'environment',
      message: 'repo b ran out of memory at 6 GB: give Docker more memory or lower RESERVE_MEMORY_GB',
    });
    expect(repo.rows.map((row) => [row.status, row.exitCode])).toEqual([
      ['passed', 0],
      ['failed', 137],
      ['passed', 0],
    ]);
    expect(checkDocuments().find((document) => document.command === 'b')).toMatchObject({
      exitCode: 137,
      tail: 'ran out of memory at 6 GB',
    });
    expect(repo.results[0]?.tail).toContain('output of a #1');
    expect(repo.results[2]?.tail).toContain('output of c #1');
  });

  it('does not retry a timeout or an ordinary failure', async () => {
    const { pool, input, repoOf, spawned } = setup({ exits: (command) => (command === 'a' ? 124 : 1) });
    const repo = repoOf(['a', 'b']);
    await pool.runAll(input, 'a1', [repo]);
    expect(spawned).toHaveLength(2);
    expect(repo.results.map((result) => result?.exitCode)).toEqual([124, 1]);
  });

  it('does not take a kill by a Stop for a memory kill and starts no new container', async () => {
    const { pool, input, repoOf, spawned } = setup({ exits: () => 137, halted: () => true });
    const repo = repoOf(['a']);
    await pool.runAll(input, 'a1', [repo]);
    expect(spawned).toHaveLength(1);
    expect(repo.results[0]).toMatchObject({ exitCode: 137 });
    expect(repo.results[0]?.tail).not.toContain('ran out of memory');
  });

  it('never has more check containers alive than CHECKS_PARALLEL during a retry', async () => {
    const { pool, inputOf, repoOf, alive, spawned } = setup({
      exits: (_command, _launch, attempt) => (attempt === 1 ? 137 : 0),
    });
    await Promise.all([
      pool.runAll(inputOf('r1'), 'a1', [repoOf(['a', 'b', 'c', 'd', 'e'])]),
      pool.runAll(inputOf('r2'), 'a2', [repoOf(['f', 'g', 'h', 'i', 'j'])]),
    ]);
    expect(spawned).toHaveLength(20);
    expect(alive.max).toBe(2);
  });

  it('runs the commands of two runs in one line of CHECKS_PARALLEL places', async () => {
    const { pool, inputOf, repoOf, alive, spawned } = setup({ exits: () => 0, limit: { value: 3 } });
    const first = repoOf(['a1', 'b1', 'c1']);
    const second = repoOf(['a2', 'b2', 'c2']);
    await Promise.all([pool.runAll(inputOf('r1'), 'a1', [first]), pool.runAll(inputOf('r2'), 'a2', [second])]);
    expect(alive.max).toBe(3);
    expect(spawned).toHaveLength(6);
    expect(first.results.map((result) => result?.tail)).toEqual([
      expect.stringContaining('output of a1'),
      expect.stringContaining('output of b1'),
      expect.stringContaining('output of c1'),
    ]);
    expect(second.results.map((result) => result?.tail)).toEqual([
      expect.stringContaining('output of a2'),
      expect.stringContaining('output of b2'),
      expect.stringContaining('output of c2'),
    ]);
  });

  it('runs each check command with the number of its place', async () => {
    const { pool, inputOf, repoOf, spawned } = setup({ exits: () => 0, limit: { value: 2 } });
    await pool.runAll(inputOf('r1'), 'a1', [repoOf(['a', 'b'])]);
    expect(spawned.map((launch) => launch.checkPlace).sort()).toEqual([0, 1]);
  });

  it('shows a waiting command its place in the line and starts it when a place frees', async () => {
    const { pool, input, repoOf, logs } = setup({ exits: () => 0, limit: { value: 1 }, tick: 1000 });
    const repo = repoOf(['a', 'b', 'c']);
    const queued = Date.UTC(2026, 0, 1);
    await pool.runAll(input, 'a1', [repo]);
    const waiting = logs.filter((entry) => entry.body?.startsWith('waiting for a free check slot'));
    expect(waiting.filter((entry) => entry.command === 2).map((entry) => entry.body)).toEqual([
      'waiting for a free check slot (1 ahead)\n',
      'waiting for a free check slot (0 ahead)\n',
    ]);
    expect(repo.results).toHaveLength(3);
    expect(repo.rows.map((row) => row.startedAt)).toEqual(
      [0, 1000, 2000].map((ms) => new Date(queued + ms).toISOString()),
    );
  });

  it('takes the waiting commands of a stopped run out of the line', async () => {
    const { pool, inputOf, repoOf, spawned } = setup({ exits: () => 0, limit: { value: 1 } });
    const stopped = pool.runAll(inputOf('r1'), 'a1', [repoOf(['a1', 'b1', 'c1'])]);
    const other = repoOf(['a2', 'b2', 'c2']);
    const kept = pool.runAll(inputOf('r2'), 'a2', [other]);
    pool.stopWaiting('r1');
    await expect(stopped).rejects.toBeInstanceOf(ChecksStopped);
    await kept;
    expect(spawned.map((launch) => launch.project?.shell).sort()).toEqual(['a1', 'a2', 'b2', 'c2']);
    expect(other.results).toHaveLength(3);
  });

  it('keeps the place of a run for the later checks steps: a replayed step goes before a younger run’s commands', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { pool, inputOf, repoOf, spawned } = setup({
      exits: () => 0,
      limit: { value: 1 },
      holdClose: (launch) => (launch.project?.shell === 'b1' ? held : undefined),
    });
    const [older, younger] = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'];
    await pool.runAll(inputOf('r1', older), 'a1', [repoOf(['a1'])]);
    const second = pool.runAll(inputOf('r2', younger), 'a2', [repoOf(['b1', 'b2', 'b3'])]);
    const replay = pool.runAll(inputOf('r1', older), 'a3', [repoOf(['x'])]);
    release();
    await Promise.all([second, replay]);
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['a1', 'b1', 'x', 'b2', 'b3']);
  });

  it('starts the command of a run that fixes main before an older run’s waiting command', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { pool, inputOf, repoOf, spawned } = setup({
      exits: () => 0,
      limit: { value: 1 },
      holdClose: (launch) => (launch.project?.shell === 'a1' ? held : undefined),
    });
    const [older, younger] = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'];
    const first = pool.runAll(inputOf('r0', older), 'a0', [repoOf(['a1'])]);
    const waiting = pool.runAll(inputOf('r1', older), 'a2', [repoOf(['b1'])]);
    const fix = pool.runAll(inputOf('r2', younger, 'web'), 'a3', [repoOf(['fix'])]);
    release();
    await Promise.all([first, waiting, fix]);
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['a1', 'fix', 'b1']);
  });

  it('reads CHECKS_PARALLEL when a command asks for a place', async () => {
    const limit = { value: 1 };
    const { pool, inputOf, repoOf } = setup({ exits: () => 0, limit, tick: 1000 });
    const repo = repoOf(['a', 'b', 'c']);
    const first = pool.runAll(inputOf('r1'), 'a1', [repo]);
    limit.value = 2;
    const second = pool.runAll(inputOf('r2'), 'a2', [repoOf(['d'])]);
    await Promise.all([first, second]);
    expect(repo.rows[1]?.startedAt).toBe(new Date(Date.UTC(2026, 0, 1)).toISOString());
  });

  it('starts no container for a run that is already stopped when its command asks for a place', async () => {
    const { pool, inputOf, repoOf, spawned } = setup({ exits: () => 0, stopped: (key) => key === 'r1' });
    const stopped = expect(pool.runAll(inputOf('r1'), 'a1', [repoOf(['a1', 'b1'])])).rejects.toBeInstanceOf(
      ChecksStopped,
    );
    const other = repoOf(['a2']);
    await pool.runAll(inputOf('r2'), 'a2', [other]);
    await stopped;
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['a2']);
    expect(other.results).toHaveLength(1);
  });

  it('runs a rerun command in the same line', async () => {
    const { pool, input } = setup({ exits: () => 0, limit: { value: 1 } });
    let finish: () => void = () => undefined;
    const events: string[] = [];
    const need = { command: 1, browser: 0 };
    const first = pool.withPlace(
      input,
      need,
      () => undefined,
      () => new Promise<void>((resolve) => (finish = resolve)).then(() => void events.push('first done')),
    );
    const second = pool.withPlace(
      input,
      need,
      (ahead) => void events.push(`waits ${ahead} ahead`),
      () => Promise.resolve().then(() => void events.push('second ran')),
    );
    await Promise.resolve();
    expect(events).toEqual(['waits 0 ahead']);
    finish();
    await Promise.all([first, second]);
    expect(events).toEqual(['waits 0 ahead', 'first done', 'second ran']);
  });

  it('tells the live hub on every row change, so a window sees running and then passed', async () => {
    const live = new LiveHub();
    const { pool, input, repoOf } = setup({ exits: () => 0, live });
    const repo = repoOf(['a']);
    const seen: string[] = [];
    live.onChanged((change) =>
      seen.push(`${change.kind}:${change.key}:${change.kind === 'check' ? change.step : ''}:${repo.rows[0].status}`),
    );
    await pool.runAll(input, 'a1', [repo]);
    expect(seen).toEqual(['check:r1:checks:undefined', 'check:r1:checks:running', 'check:r1:checks:passed']);
  });

  describe('the cores of a check', () => {
    const eight = async () => ({ cpus: 8 });
    const e2e = { run: 'npx e2e run', browser: true, artifacts: 'shots', cores: 2, browserCores: 2 };
    /** A fake sandbox that keeps the cores a browser holds, as MachineLimits does. */
    const holds = () => {
      const held = new Set<number>();
      const events: string[] = [];
      return {
        held,
        events,
        holdCores: (cores: number[]) => {
          cores.forEach((core) => held.add(core));
          events.push(`hold ${cores.join(',')}`);
          return () => {
            cores.forEach((core) => held.delete(core));
            events.push(`release ${cores.join(',')}`);
          };
        },
      };
    };

    it('runs a check that names no cores on four cores, and one that names cores on those', async () => {
      const { pool, input, repoOf, spawned } = setup({ exits: () => 0, readCores: eight, limit: { value: 1 } });
      const repo = repoOf(
        ['npm test', 'node a.js', 'node b.js'],
        ['npm test', { run: 'node a.js', cores: 1 }, { run: 'node b.js', cores: 12 }],
      );
      await pool.runAll(input, 'a1', [repo]);
      const byCommand = Object.fromEntries(spawned.map((launch) => [launch.project?.shell, launch.cpuSlice]));
      expect(byCommand).toEqual({
        'npm test': { cores: [0, 1, 2, 3] },
        'node a.js': { cores: [0] },
        'node b.js': { cores: [0, 1, 2, 3, 4, 5, 6, 7] },
      });
    });

    it('holds the browser cores of a browser check until it ends and gives its command the others', async () => {
      const sandbox = holds();
      const seen: { held: number[]; events: string[] }[] = [];
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        const outcome = await run({ network: 'swarmloop-check-r1-1', env: [] });
        seen.push({ held: [...sandbox.held], events: [...sandbox.events] });
        return outcome;
      };
      const { pool, input, repoOf, spawned } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
      });
      await pool.runAll(input, 'a1', [repoOf(['npx e2e run'], [e2e])]);
      expect(spawned[0]?.cpuSlice).toEqual({ cores: [0, 1] });
      expect(seen).toEqual([{ held: [2, 3], events: ['hold 2,3'] }]);
      expect(sandbox.events).toEqual(['hold 2,3', 'release 2,3']);
    });

    it('releases the browser cores when the browser check fails', async () => {
      const sandbox = holds();
      const browser: BrowserRunner = () => Promise.reject(new Error('serve failed'));
      const { pool, input, repoOf } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
      });
      await expect(pool.runAll(input, 'a1', [repoOf(['npx e2e run'], [e2e])])).rejects.toThrow('serve failed');
      expect(sandbox.events).toEqual(['hold 2,3', 'release 2,3']);
    });

    it('shares eight CPUs between two runs in turn, never above CHECKS_PARALLEL, with the browser cores held to its end', async () => {
      const sandbox = holds();
      let finishBrowser: () => void = () => undefined;
      const browserDone = new Promise<void>((resolve) => (finishBrowser = resolve));
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => {
        const outcome = await run({ network: 'swarmloop-check-r2-1', env: [] });
        const during = [...sandbox.held];
        finishBrowser();
        return Object.assign(outcome, { tail: JSON.stringify(during) });
      };
      const { pool, inputOf, repoOf, spawned, alive } = setup({
        exits: () => 0,
        readCores: eight,
        holdCores: sandbox.holdCores,
        browser,
        limit: { value: 3 },
        holdClose: (launch) => (['a', 'b'].includes(launch.project?.shell ?? '') ? browserDone : undefined),
      });
      const small = repoOf(
        ['a', 'b'],
        [
          { run: 'a', cores: 1 },
          { run: 'b', cores: 2 },
        ],
      );
      const big = repoOf(['c', 'npx e2e run'], ['c', { ...e2e, cores: 1, browserCores: 3 }]);
      await Promise.all([pool.runAll(inputOf('r1'), 'a1', [small]), pool.runAll(inputOf('r2'), 'a2', [big])]);
      const cores = Object.fromEntries(spawned.map((launch) => [launch.project?.shell, launch.cpuSlice?.cores]));
      expect(cores).toEqual({ a: [0], b: [1, 2], c: [3, 4, 5, 6], 'npx e2e run': [3] });
      expect(big.results[1]?.tail).toContain('[4,5,6]');
      expect(sandbox.events).toEqual(['hold 4,5,6', 'release 4,5,6']);
      expect(alive.max).toBeLessThanOrEqual(3);
    });
  });

  describe('a browser check', () => {
    const e2e = { run: 'npx e2e run', browser: true, artifacts: 'shots' };

    it('runs through the browser runner, which gives the launch its network and variables', async () => {
      const entries: unknown[] = [];
      const browser: BrowserRunner = async (_input, _repo, entry, run) => {
        entries.push({ index: entry.row.commandIndex, artifacts: entry.artifacts });
        return run({ network: 'swarmloop-check-r1-1', env: [{ name: 'SWARMLOOP_APP_URL', value: 'http://app/' }] });
      };
      const { pool, input, repoOf, spawned } = setup({ exits: () => 0, browser });
      const repo = repoOf(['npx e2e run', 'npm test'], [e2e, 'npm test']);
      await pool.runAll(input, 'a1', [repo]);
      expect(entries).toEqual([{ index: 0, artifacts: 'shots' }]);
      const [browserLaunch, plainLaunch] = ['npx e2e run', 'npm test'].map((command) =>
        spawned.find((launch) => launch.project?.shell === command),
      );
      expect(browserLaunch).toMatchObject({
        network: 'swarmloop-check-r1-1',
        env: [{ name: 'SWARMLOOP_APP_URL', value: 'http://app/' }],
      });
      expect(plainLaunch?.network).toBeUndefined();
      expect(plainLaunch?.env).toBeUndefined();
    });

    it('carries the files block of a failed run on its result', async () => {
      const browser: BrowserRunner = async (_input, _repo, _entry, run) => ({
        ...(await run({ network: 'swarmloop-check-r1-1', env: [] })),
        files: 'Files of this check',
      });
      const { pool, input, repoOf } = setup({ exits: () => 1, browser });
      const repo = repoOf(['npx e2e run'], [e2e]);
      await pool.runAll(input, 'a1', [repo]);
      expect(repo.results[0]).toMatchObject({ exitCode: 1, files: 'Files of this check' });
    });

    it('leaves no failure and no running row when the renderer was down', async () => {
      const browser: BrowserRunner = async () => ({ exitCode: 1, tail: 'red', rendererDown: 'connection refused' });
      const { pool, input, repoOf, checkDocuments } = setup({ exits: () => 0, browser });
      const repo = repoOf(['npx e2e run'], [e2e]);
      await pool.runAll(input, 'a1', [repo]);
      expect(repo.results[0]?.rendererDown).toBe('connection refused');
      expect(repo.rows[0].status).toBe('failed');
      expect(checkDocuments()).toEqual([]);
    });

    it('lets browser checks on one artifacts folder take turns while holding no place, so another check runs', async () => {
      const live = new LiveHub();
      let plainPassed = () => undefined as void;
      const plainDone = new Promise<void>((resolve) => {
        plainPassed = resolve;
      });
      const started: number[] = [];
      const browser: BrowserRunner = async (_input, _repo, entry, run) => {
        started.push(entry.row.commandIndex);
        if (entry.row.commandIndex === 0) await plainDone;
        return run({ network: 'swarmloop-check-r1-1', env: [] });
      };
      const { pool, input, repoOf } = setup({ exits: () => 0, browser, live, limit: { value: 2 } });
      const repo = repoOf(['npx e2e run', 'npx e2e other'], [e2e, { ...e2e, run: 'npx e2e other' }]);
      const plain = repoOf(['npm test']);
      let secondWhilePlainPassed: string | undefined = 'unset';
      live.onChanged(() => {
        if (plain.rows[0].status === 'passed' && secondWhilePlainPassed === 'unset') {
          secondWhilePlainPassed = repo.rows[1].status;
          plainPassed();
        }
      });
      await pool.runAll(input, 'a1', [repo, plain]);
      expect(secondWhilePlainPassed).toBeUndefined();
      expect(started).toEqual([0, 1]);
      expect([...repo.rows, ...plain.rows].map((row) => row.status)).toEqual(['passed', 'passed', 'passed']);
    });

    it('starts only after the other checks of its repository have ended', async () => {
      let plainHeld = () => undefined as void;
      let plainRunning = () => undefined as void;
      const held = new Promise<void>((resolve) => {
        plainHeld = resolve;
      });
      const running = new Promise<void>((resolve) => {
        plainRunning = resolve;
      });
      const started: number[] = [];
      const browser: BrowserRunner = async (_input, _repo, entry, run) => {
        started.push(entry.row.commandIndex);
        return run({ network: 'swarmloop-check-r1-1', env: [] });
      };
      const { pool, input, repoOf } = setup({
        exits: () => 0,
        browser,
        holdClose: (launch) => {
          if (launch.project?.shell !== 'npm test') return undefined;
          plainRunning();
          return held;
        },
      });
      const repo = repoOf(['npx e2e run', 'npm test'], [e2e, 'npm test']);
      const finished = pool.runAll(input, 'a1', [repo]);
      await running;
      expect(started).toEqual([]);
      plainHeld();
      await finished;
      expect(started).toEqual([0]);
      expect(repo.rows.map((row) => row.status)).toEqual(['passed', 'passed']);
    });

    it('gives the browser check the place its run holds, before the commands of runs that reached checks later', async () => {
      const browser: BrowserRunner = (_input, _repo, _entry, run) => run({ network: 'swarmloop-check-r1-1', env: [] });
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const { pool, inputOf, repoOf, spawned, logs } = setup({
        exits: () => 0,
        limit: { value: 1 },
        browser,
        holdClose: (launch) => (launch.project?.shell === 'b1' ? held : undefined),
      });
      const browserWaits = () => logs.some((entry) => entry.key === 'r1' && entry.command === 1);
      const joined = new Promise<void>((resolve) => {
        const wait = () => (browserWaits() ? resolve() : void setImmediate(wait));
        wait();
      });
      void joined.then(release);
      await Promise.all([
        pool.runAll(inputOf('r1'), 'a1', [repoOf(['a1', 'npx e2e run'], ['a1', e2e])]),
        pool.runAll(inputOf('r2'), 'a2', [repoOf(['b1', 'b2'])]),
        pool.runAll(inputOf('r3'), 'a3', [repoOf(['c1', 'c2'])]),
      ]);
      expect(spawned.map((launch) => launch.project?.shell)).toEqual(['a1', 'npx e2e run', 'b1', 'b2', 'c1', 'c2']);
      const first = logs.find((entry) => entry.key === 'r1' && entry.command === 1 && entry.body);
      expect(first?.body).toBe('waiting for a free check slot (0 ahead)\n');
    });

    describe('in the line with a younger run on real cores', () => {
      const wide = { ...e2e, cores: 4, browserCores: 2 };
      const [older, younger] = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'];
      /** The older run (key r2) holds a1 and has the browser check behind it; the younger run (key r1) has two 4-core checks. */
      const start = (cpus: number) => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        let secondStarted: () => void = () => undefined;
        const started = new Promise<void>((resolve) => (secondStarted = resolve));
        const browser: BrowserRunner = (_input, _repo, _entry, run) =>
          run({ network: 'swarmloop-check-r2-1', env: [] });
        const made = setup({
          exits: () => 0,
          limit: { value: 3 },
          readCores: async () => ({ cpus }),
          holdCores: () => () => undefined,
          browser,
          holdClose: (launch) => {
            if (launch.project?.shell === 'b2') secondStarted();
            return launch.project?.shell === 'a1' ? held : undefined;
          },
        });
        const runs = [
          made.pool.runAll(made.inputOf('r2', older), 'a2', [made.repoOf(['a1', 'npx e2e run'], ['a1', wide])]),
          made.pool.runAll(made.inputOf('r1', younger), 'a1', [made.repoOf(['b1', 'b2'])]),
        ];
        return { ...made, release, started, runs };
      };
      const shells = (spawned: SandboxLaunch[]) => spawned.map((launch) => launch.project?.shell);

      it('on 8 CPUs keeps the cores its browser check needs from the younger run’s checks', async () => {
        const { spawned, release, runs } = start(8);
        release();
        await Promise.all(runs);
        expect(shells(spawned)).toEqual(['a1', 'npx e2e run', 'b1', 'b2']);
      });

      it('on 16 CPUs starts the younger run’s checks on the cores it does not need, and still runs the browser check', async () => {
        const { spawned, release, started, runs } = start(16);
        await started;
        expect(shells(spawned)).toEqual(['a1', 'b1', 'b2']);
        const [first, ...others] = spawned.map((launch) => launch.cpuSlice?.cores ?? []);
        expect(others.flat().filter((core) => first?.includes(core))).toEqual([]);
        release();
        await Promise.all(runs);
        expect(shells(spawned)).toEqual(['a1', 'b1', 'b2', 'npx e2e run']);
      });
    });

    it('runs as any check when the manifest does not mark it a browser check', async () => {
      const browser = jest.fn();
      const { pool, input, repoOf, spawned } = setup({ exits: () => 0, browser });
      await pool.runAll(input, 'a1', [repoOf(['npm test'], [{ run: 'npm test', paths: ['src'] }])]);
      expect(browser).not.toHaveBeenCalled();
      expect(spawned).toHaveLength(1);
    });
  });
});
