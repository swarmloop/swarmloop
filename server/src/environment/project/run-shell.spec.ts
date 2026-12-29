import { EventEmitter } from 'events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import type { LiveLog, LiveLogPart } from '../../contract/views/live';
import { checkOutputPath } from '../../core/output/check-output';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { WorkPeaks } from '../../history/visits/work-peaks';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import { StepStopped } from '../../agent/run/step-stopped';
import { runShell, type ShellDeps } from './run-shell';

const COMMAND = 'npm test';

function world(printed: number, bursts = 1, waits?: string) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-shell-'));
  const clock = new FakeClock();
  const sent: LiveLog[] = [];
  const sandbox = {
    stats: jest.fn().mockResolvedValue({ cpuPercent: 1, rssBytes: 1024 }),
    kill: jest.fn().mockResolvedValue(undefined),
    spawn: jest.fn((_given?: unknown, held?: { onWait?: (text: string) => void }) => {
      if (waits) {
        held?.onWait?.(waits);
      }
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        containerName: 'swarmloop-shell',
      });
      const each = Math.ceil(printed / bursts);
      const burst = async (round: number): Promise<void> => {
        const from = round * each;
        const lines = Array.from({ length: Math.min(each, printed - from) }, (_, i) => `out ${from + i}\n`);
        child.stdout.write(lines.join(''));
        await new Promise((next) => setImmediate(next));
        if (bursts > 1) {
          clock.advance(1000);
        }
        return round + 1 < bursts ? burst(round + 1) : undefined;
      };
      setImmediate(() => void burst(0).then(() => child.emit('close', 0)));
      return Promise.resolve(child);
    }),
  };
  const live = { log: (entry: LiveLog) => void sent.push(entry) };
  const deps = { root, clock, sandbox, live } as unknown as ShellDeps;
  const input = {
    run: { activeAttempt: 'attempt-1' } as RunEntity,
    key: 'r1',
    step: 'implement',
    mounts: [],
    runtime: 'claude',
  } as unknown as Parameters<typeof runShell>[1];
  const mount = { hostPath: '/somewhere/repo', containerPath: '/work/repo' };
  const launch = {} as ProjectLaunch;
  return { root, deps, input, mount, launch, sent };
}

const fileLines = (file: string) => readFileSync(file, 'utf8').trimEnd().split('\n');

describe('runShell', () => {
  it('returns the last 80 lines of a check with a mark, and its file holds all 500 lines', async () => {
    const w = world(498);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

    const result = await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

    const all = fileLines(file);
    expect(all).toHaveLength(500);
    const [mark, ...rest] = result.tail.split('\n');
    expect(mark).toBe(
      '… 420 earlier lines not shown; the whole output: /work/logs/implement-attempt-1-command-0-log.txt',
    );
    expect(rest).toEqual(all.slice(-80));
  });

  it('tells the sandbox whether a container is a setup or a check', async () => {
    const w = world(1);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');
    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

    const held = (w.deps.sandbox.spawn as jest.Mock).mock.calls.map(([, given]) => given.work);
    expect(held).toEqual(['setup', 'check']);
  });

  it('hands the place of a check to its container and gives a setup none', async () => {
    const w = world(1);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');
    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file }, undefined, 2);

    const launches = (w.deps.sandbox.spawn as jest.Mock).mock.calls.map(([given]) => given);
    expect(launches[0]).not.toHaveProperty('checkPlace');
    expect(launches[1]).toEqual(expect.objectContaining({ checkPlace: 2 }));
  });

  it('gives a setup the same tail, mark and whole file', async () => {
    const w = world(498);

    const result = await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');

    const logs = join(w.root, 'data', 'runs', 'r1', 'logs');
    const names = readdirSync(logs).filter((name) => name !== 'setup-output-log.txt');
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^implement-attempt-1-setup-repo-[0-9a-f]{8}-log\.txt$/);
    const all = fileLines(join(logs, names[0]));
    expect(all).toHaveLength(500);
    const [mark, ...rest] = result.tail.split('\n');
    expect(mark).toBe(`… 420 earlier lines not shown; the whole output: /work/logs/${names[0]}`);
    expect(rest).toEqual(all.slice(-80));
    expect(existsSync(join(logs, 'setup-output-log.txt'))).toBe(true);
  });

  it('adds no mark to a short output', async () => {
    const w = world(3);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

    const result = await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

    expect(result.tail).toBe(['$ npm test', 'out 0', 'out 1', 'out 2', 'exit 0'].join('\n'));
  });

  it('gives a setup and a check each an empty /tmp folder of the run, left over files gone', async () => {
    const w = world(1);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);
    const setupTmp = join(w.root, 'worktrees', '.tmp', 'r1', 'setup-repo');
    const checkTmp = join(w.root, 'worktrees', '.tmp', 'r1', 'checks-repo-0');
    mkdirSync(setupTmp, { recursive: true });
    writeFileSync(join(setupTmp, 'old'), 'x');

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');
    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });
    writeFileSync(join(checkTmp, 'scratch'), 'x');
    expect(readdirSync(checkTmp)).toEqual(['scratch']);
    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

    const launches = (w.deps.sandbox.spawn as jest.Mock).mock.calls.map(([given]) => given);
    expect(launches.map((given) => given.tmp)).toEqual([
      { hostPath: setupTmp, containerPath: '/tmp' },
      { hostPath: checkTmp, containerPath: '/tmp' },
      { hostPath: checkTmp, containerPath: '/tmp' },
    ]);
    expect(readdirSync(setupTmp)).toEqual([]);
    expect(readdirSync(checkTmp)).toEqual([]);
  });

  it('names the /tmp folder of a check after its unit when another owner gives one, else after the repository and index', async () => {
    const w = world(1);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file, unit: 'screens-repo' });
    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

    const launches = (w.deps.sandbox.spawn as jest.Mock).mock.calls.map(([given]) => given);
    expect(launches.map((given) => given.tmp.hostPath.split('/').at(-1))).toEqual([
      'checks-screens-repo',
      'checks-repo-0',
    ]);
  });

  it('sends a check log in parts that hold only the lines added since the previous one, and each sample once', async () => {
    const w = world(3000, 6);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 3);
    (w.input as { samples: unknown[] }).samples = [];

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 3, file });

    const parts = w.sent.filter((entry): entry is LiveLogPart => 'at' in entry);
    const written = readFileSync(file, 'utf8');
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((part) => part.command === 3)).toBe(true);
    expect(parts.reduce((next, part) => (part.at === next ? next + part.text.length : -1), 0)).toBe(written.length);
    expect(parts.map((part) => part.text).join('')).toBe(written);
    expect(parts[0]).toMatchObject({ at: 0, text: '$ npm test\n' });
    expect(Math.max(...parts.map((part) => part.text.length))).toBeLessThan(written.length / 3);
    const samples = parts.flatMap((part) => part.samples ?? []);
    expect(samples.length).toBeGreaterThan(0);
    expect((w.input as { samples: unknown[] }).samples).toHaveLength(samples.length);
  });

  it('shows the last lines of a setup as a note', async () => {
    const w = world(300);

    await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');

    const notes = w.sent.filter((entry) => 'body' in entry);
    expect(notes.length).toBeGreaterThan(0);
    expect(w.sent.every((entry) => !('at' in entry))).toBe(true);
    const last = notes.at(-1) as { body: string };
    expect(last.body.split('\n')).toHaveLength(201);
    expect(last.body.endsWith('exit 0\n')).toBe(true);
  });

  it('keeps the unfinished line a halted check printed, removes its container, and writes nothing after the halt', async () => {
    const w = world(0);
    const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);
    const halt = new AbortController();
    const reason = new StepStopped();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      containerName: 'swarmloop-shell',
    });
    halt.signal.addEventListener('abort', () => child.emit('error', reason));
    let spawned: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const remove = jest.fn().mockResolvedValue(undefined);
    const spawn = jest.fn(() => {
      child.stdout.write('half');
      spawned();
      return Promise.resolve(child);
    });
    const deps = {
      ...w.deps,
      signal: () => halt.signal,
      sandbox: { ...w.deps.sandbox, spawn, remove },
    } as unknown as ShellDeps;

    const running = runShell(deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });
    await started;
    await new Promise((next) => setImmediate(next));
    halt.abort(reason);
    await expect(running).rejects.toBe(reason);
    child.stdout.write('late\n');
    await new Promise((next) => setImmediate(next));

    const text = readFileSync(file, 'utf8');
    expect(text).toContain('half');
    expect(text).not.toContain('late');
    expect(remove).toHaveBeenCalledWith('swarmloop-shell');
  });

  describe('the kept needs', () => {
    const NEED = { memoryBytes: 1.2 * 1024 ** 3, cpus: 1 };

    it('makes a setup wait in the gate line with its kept need, and writes the words of the room as a line of its log', async () => {
      const asked: unknown[] = [];
      const w = world(1, 1, 'waiting for memory: needs 1.2 GB, 0.4 GB free');
      w.deps.needs = {
        need: (key, writes) => {
          asked.push([key, writes]);
          return NEED;
        },
      };

      const result = await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'setup');

      const [, hold] = (w.deps.sandbox.spawn as jest.Mock).mock.calls[0] as [unknown, unknown];
      expect(hold).toEqual({ onPaused: expect.any(Function), work: 'setup', need: NEED, onWait: expect.any(Function) });
      expect(asked).toEqual([[{ repository: 'repo', kind: 'setup', name: 'setup' }, false]]);
      expect(result.tail.split('\n')).toContain('waiting for memory: needs 1.2 GB, 0.4 GB free');
    });

    it('leaves the line of a check to its own place: its container carries no need', async () => {
      const w = world(1);
      w.deps.needs = { need: () => NEED };
      const file = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);

      await runShell(w.deps, w.input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file });

      expect((w.deps.sandbox.spawn as jest.Mock).mock.calls[0]?.[1]).toEqual({
        onPaused: expect.any(Function),
        work: 'check',
      });
    });

    it('notes the samples of a setup and of each check under their keys, and keeps handing them to the visit', async () => {
      const w = world(1);
      const peaks = new WorkPeaks();
      const input = { ...w.input, peaks, samples: [] };
      const named = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 0);
      const plain = checkOutputPath(w.root, 'r1', 'implement', 'attempt-1', 1);

      await runShell(w.deps, input, w.launch, COMMAND, w.mount, 'setup');
      await runShell(w.deps, input, w.launch, COMMAND, w.mount, 'checks', { index: 0, file: named, name: 'unit' });
      await runShell(w.deps, input, w.launch, COMMAND, w.mount, 'checks', { index: 1, file: plain });

      expect(peaks.list().map((peak) => peak.key)).toEqual([
        { repository: 'repo', kind: 'setup', name: 'setup' },
        { repository: 'repo', kind: 'check', name: 'unit' },
        { repository: 'repo', kind: 'check', name: COMMAND },
      ]);
      expect(input.samples).toHaveLength(3);
    });

    it('notes the samples of a check run again with no entry of its own under the check key, by its name', async () => {
      const w = world(1);
      const peaks = new WorkPeaks();
      const input = { ...w.input, peaks, samples: [] };

      await runShell(w.deps, { ...input, checkName: 'unit' }, w.launch, COMMAND, w.mount, 'checks');
      await runShell(w.deps, input, w.launch, COMMAND, w.mount, 'checks');

      expect(peaks.list().map((peak) => peak.key)).toEqual([
        { repository: 'repo', kind: 'check', name: 'unit' },
        { repository: 'repo', kind: 'check', name: COMMAND },
      ]);
    });
  });
});
