import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { memoryStoredModels } from '../../agent/models/stored-models.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { FakeCliSandbox } from '../../testing/fakes/fake-cli';
import { SandboxConnectionProbe } from './connection-probe';

describe('SandboxConnectionProbe.check', () => {
  let root: string;
  let sandbox: FakeCliSandbox;
  let probe: SandboxConnectionProbe;
  const check = () => probe.check('codex', [{ name: 'CODEX_AUTH', value: 'x' }], ['codex', 'login', 'status']);

  beforeEach(() => {
    jest.useFakeTimers();
    root = mkdtempSync(join(tmpdir(), 'connection-probe-'));
    sandbox = new FakeCliSandbox();
    probe = new SandboxConnectionProbe(
      new AppConfig(testEnv({ SWARMLOOP_ROOT: root })),
      sandbox as unknown as SandboxService,
      memoryStoredModels(new FakeClock()).stored,
    );
  });
  afterEach(() => {
    jest.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it('gives the output and removes the container when the command ends', async () => {
    sandbox.script = (child) => {
      child.say('ok\n');
      child.exit(0);
    };
    const pending = check();
    await jest.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toEqual({ ok: true, output: 'ok' });
    expect(sandbox.removed).toEqual([sandbox.children[0].containerName]);
  });

  it('mounts only an empty folder, never a path under worktrees', async () => {
    sandbox.script = (child) => child.exit(0);
    const pending = check();
    await jest.advanceTimersByTimeAsync(0);
    await pending;
    const empty = join(root, 'data', 'empty-work');
    expect(sandbox.launches[0].mounts).toEqual([{ hostPath: empty, containerPath: '/work' }]);
    expect(sandbox.launches[0].mounts?.some((mount) => mount.hostPath.startsWith(join(root, 'worktrees')))).toBe(false);
    expect(existsSync(empty)).toBe(true);
  });

  it('ends with an error and removes the container when the command hangs', async () => {
    const pending = check();
    const outcome = expect(pending).rejects.toThrow('the check timed out');
    await jest.advanceTimersByTimeAsync(60_000);
    await outcome;
    expect(sandbox.removed).toEqual([sandbox.children[0].containerName]);
  });

  it('removes the container when the process cannot run', async () => {
    sandbox.script = (child) => child.crash('docker went away');
    const pending = check();
    const outcome = expect(pending).rejects.toThrow('docker went away');
    await jest.advanceTimersByTimeAsync(0);
    await outcome;
    expect(sandbox.removed).toHaveLength(1);
  });

  it('gives two checks at once two container names', async () => {
    const first = check();
    const second = check();
    const outcomes = [expect(first).rejects.toThrow(), expect(second).rejects.toThrow()];
    await jest.advanceTimersByTimeAsync(60_000);
    await Promise.all(outcomes);
    const [one, two] = sandbox.children.map((child) => child.containerName);
    expect(one).not.toBe(two);
  });
});

describe('SandboxConnectionProbe.listModels', () => {
  let root: string;
  let sandbox: FakeCliSandbox;
  let probe: SandboxConnectionProbe;
  let rows: ReturnType<typeof memoryStoredModels>['rows'];

  beforeEach(() => {
    jest.useFakeTimers();
    root = mkdtempSync(join(tmpdir(), 'connection-probe-'));
    sandbox = new FakeCliSandbox();
    const { stored, rows: table } = memoryStoredModels(new FakeClock());
    rows = table;
    probe = new SandboxConnectionProbe(
      new AppConfig(testEnv({ SWARMLOOP_ROOT: root })),
      sandbox as unknown as SandboxService,
      stored,
    );
  });
  afterEach(() => {
    jest.useRealTimers();
    runtimeFor('cursor').useModelList('');
    rmSync(root, { recursive: true, force: true });
  });

  it('mounts only an empty folder, never a path under worktrees', async () => {
    sandbox.script = (child) => child.exit(0);
    const pending = probe.listModels('cursor', { CURSOR_API_KEY: 'k' });
    await jest.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toEqual([]);
    expect(sandbox.launches[0].mounts).toEqual([
      { hostPath: join(root, 'data', 'empty-work'), containerPath: '/work' },
    ]);
    expect(sandbox.launches[0].mounts?.some((mount) => mount.hostPath.startsWith(join(root, 'worktrees')))).toBe(false);
  });

  it('stores the list that came back in the table and gives it to the runtime', async () => {
    sandbox.script = (child) => {
      child.say('grok-4.7 - Grok 4.7\ngrok-4.7-high - Grok 4.7 High\n');
      child.exit(0);
    };
    const pending = probe.listModels('cursor', { CURSOR_API_KEY: 'k' });
    await jest.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toEqual(['grok-4.7 - Grok 4.7', 'grok-4.7-high - Grok 4.7 High']);
    expect(rows.get('cursor')?.modelList).toContain('grok-4.7-high');
    expect(runtimeFor('cursor').efforts('grok-4.7')).toEqual(['high']);
  });
});
