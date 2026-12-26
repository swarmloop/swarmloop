import 'reflect-metadata';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ReadinessItem, ReadinessPart } from '../contract/views/readiness';
import { instantBackoff } from '../integrations/instant-backoff.spec-helpers';
import { imageName } from '../sandbox/images/image-resolver';
import { LiveWatches } from '../live/watch-registry';
import { ReadinessStalls } from './stalls';
import { GB, readinessWorld } from './readiness.service.spec-helpers';

describe('ReadinessService', () => {
  const { world, setup, firstReport, itemOf, listener } = readinessWorld();

  it('is ok everywhere when a run can start, and only credentials are warned about without a token', async () => {
    const { items } = await setup().report();
    expect(items.map((item) => item.id)).toEqual([
      'docker',
      'arch',
      'images',
      'disk',
      'paths',
      'ports',
      'model-credential',
      'code-host-token',
      'backlog-pass',
    ]);
    expect(items.filter((item) => item.status !== 'ok').map((item) => item.id)).toEqual(['code-host-token']);
    for (const item of items) {
      expect(item.line).not.toContain('\n');
      expect(item.action).not.toBe('');
    }
  });

  it("shows Docker's CPUs, memory and the room for sandbox work once docker has answered with them", async () => {
    const service = setup({ AGENTS_PARALLEL: null, CHECKS_PARALLEL: null });
    world.docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 16750372454\n' : ''));
    await world.sandbox.machine();
    expect((await itemOf(service, 'docker')).line).toBe(
      '8 CPUs · 15.6 GB · 13.6 GB for sandbox work, agents within 8 CPUs',
    );
  });

  it('names the room and the set upper bounds', async () => {
    const both = setup({ AGENTS_PARALLEL: 2, CHECKS_PARALLEL: 5 });
    world.docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await world.sandbox.machine();
    expect((await itemOf(both, 'docker')).line).toBe(
      '8 CPUs · 23.4 GB · 21.4 GB for sandbox work, agents within 8 CPUs, at most 2 agents (AGENTS_PARALLEL), at most 5 checks (CHECKS_PARALLEL)',
    );
    const one = setup({ AGENTS_PARALLEL: null, CHECKS_PARALLEL: 1 });
    world.docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await world.sandbox.machine();
    expect((await itemOf(one, 'docker')).line).toBe(
      '8 CPUs · 23.4 GB · 21.4 GB for sandbox work, agents within 8 CPUs, at most 1 check (CHECKS_PARALLEL)',
    );
  });

  it('cuts a short of every item, and the model key joins its runtimes', async () => {
    const service = setup({
      AGENTS_PLAN: 'claude:m',
      AGENTS_IMPLEMENT: 'codex:m',
      AGENTS_REVIEW: 'claude:m',
      CURSOR_API_KEY: '',
      ANTHROPIC_API_KEY: 'k',
      CODEX_AUTH: 'a',
    });
    const { items } = await service.report();
    const shorts = Object.fromEntries(items.map((item) => [item.id, item.short]));
    expect(shorts).toMatchObject({
      docker: 'running',
      arch: process.arch,
      disk: '50.0 GB free',
      paths: 'writable',
      ports: expect.stringMatching(/^\d+ · 3921$/),
      'model-credential': 'claude · codex',
      'code-host-token': 'not set',
    });
    expect(shorts.images).toMatch(/^\d+ present$/);
  });

  it('cuts the docker short, and says not running when docker is down', async () => {
    const service = setup({ CHECKS_PARALLEL: 3 });
    world.docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await world.sandbox.machine();
    expect((await itemOf(service, 'docker')).short).toBe('8 CPUs · 23 GB');
    const down = setup();
    world.docker.mockRejectedValue(new Error('no docker'));
    expect((await itemOf(down, 'docker')).short).toBe('not running');
  });

  it('says only that docker answers when no reading is kept', async () => {
    expect((await itemOf(setup(), 'docker')).line).toBe('docker answers');
  });

  it('warns of the stalls of the last hour, most frequent kind first', async () => {
    const service = setup({}, 50 * GB, undefined, [
      { startedAt: '2025-12-31T22:00:00.000Z', durationMs: 99_000, kind: 'host-paused' },
      { startedAt: '2025-12-31T23:30:00.000Z', durationMs: 20_000, kind: 'server-blocked' },
      { startedAt: '2025-12-31T23:45:00.000Z', durationMs: 12_000, kind: 'server-blocked' },
    ]);
    expect(await itemOf(service, 'stalls')).toMatchObject({
      status: 'warn',
      line: 'The server stalled 2 times in the last hour, 32 s in all (server blocked)',
      short: '2 stalls an hour',
      link: '/stats#statistics',
    });
  });

  it('says 1 time for a single stall', async () => {
    const service = setup({}, 50 * GB, undefined, [
      { startedAt: '2025-12-31T23:30:00.000Z', durationMs: 20_000, kind: 'host-paused' },
    ]);
    expect(await itemOf(service, 'stalls')).toMatchObject({
      line: 'The server stalled 1 time in the last hour, 20 s in all (machine paused)',
      short: '1 stall an hour',
    });
  });

  it('has no stalls item without stalls in the last hour', async () => {
    const service = setup({}, 50 * GB, undefined, [
      { startedAt: '2025-12-31T22:00:00.000Z', durationMs: 20_000, kind: 'host-paused' },
    ]);
    expect((await firstReport(service)).items.map((item) => item.id)).not.toContain('stalls');
  });

  it('lists the backlog pass as ok, then as a warning with since, the first line and the id, then ok again', async () => {
    expect(await itemOf(setup(), 'backlog-pass')).toMatchObject({ status: 'ok', short: 'works' });

    const failing = setup();
    world.passHealth.failed(new Error('record.proof.join is not a function\n    at x'));
    const id = world.passHealth.current()?.errorId;
    expect(await itemOf(failing, 'backlog-pass')).toMatchObject({
      status: 'warn',
      line: `The backlog pass fails since ${world.clock.iso()}: record.proof.join is not a function (${id})`,
      short: 'pass fails',
    });

    const healed = setup();
    world.passHealth.failed(new Error('x'));
    world.passHealth.succeeded();
    expect(await itemOf(healed, 'backlog-pass')).toMatchObject({ status: 'ok' });
  });

  it('does not start a version probe when Docker info fails', async () => {
    const service = setup();
    let versionStarted = false;
    world.docker.mockImplementation(async (args: string[]) => {
      if (args[0] === 'info') throw new Error('Docker unavailable');
      if (args[0] === 'version') versionStarted = true;
      return '';
    });
    expect(await itemOf(service, 'docker')).toMatchObject({ status: 'fail', line: 'docker is not running' });
    expect(versionStarted).toBe(false);
  });

  it('fails when the Docker Engine is older than 26 and passes with 26', async () => {
    const older = setup();
    world.docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? '25.0.3\n' : ''));
    const old = await itemOf(older, 'docker');
    expect(old.status).toBe('fail');
    expect(old.line).toContain('25.0.3');
    expect(old.line).toContain('Engine 26');
    expect(old.action).toBe('update Docker to Engine 26 or newer');
    expect(old.short).toBe('too old');
    const current = setup();
    world.docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? '26.1.4\n' : ''));
    expect((await itemOf(current, 'docker')).status).toBe('ok');
    const unknown = setup();
    world.docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? 'n/a' : ''));
    expect(await itemOf(unknown, 'docker')).toMatchObject({ status: 'ok', line: 'docker answers' });
  });

  it('names the volumes the server keeps its worktrees and checkouts in', async () => {
    const checkouts = join(realpathSync(tmpdir()), 'readiness-checkouts');
    const service = setup({ CHECKOUTS_ROOT: checkouts });
    const worktrees = join(realpathSync(world.dirs[0]), 'worktrees');
    const mounts = [
      { Type: 'volume', Name: 'swarmloop-worktrees', Destination: worktrees },
      { Type: 'volume', Name: 'swarmloop-checkouts', Destination: checkouts },
    ];
    world.docker.mockImplementation(async (args: string[]) => (args[0] === 'inspect' ? JSON.stringify(mounts) : ''));
    const item = await itemOf(service, 'paths');
    expect(item.status).toBe('ok');
    expect(item.line).toContain(`${worktrees} is volume swarmloop-worktrees for the daemon`);
    expect(item.line).toContain(`${checkouts} is volume swarmloop-checkouts for the daemon`);
  });

  it('fails when docker is down', async () => {
    const service = setup();
    world.docker.mockRejectedValue(new Error('Cannot connect to the Docker daemon'));
    const item = await itemOf(service, 'docker');
    expect(item.status).toBe('fail');
    expect(item.action).toBe('start Docker or mount the Docker socket');
  });

  it('fails when an image is missing and says compose pulls it', async () => {
    const service = setup();
    world.docker.mockRejectedValue(new Error('No such image'));
    const item = await itemOf(service, 'images');
    expect(item).toMatchObject({ status: 'fail', action: expect.stringContaining('docker compose up -d') });
    expect(item.line).toContain(imageName('agent-cursor'));
    expect(item.line).toContain(imageName('egress'));
    expect(item.short).toMatch(/^\d+ missing$/);
  });

  it('says check failed for a check that throws, in the build and in the stalls item', async () => {
    const service = setup();
    jest.spyOn(world.sandbox, 'daemonPlace').mockRejectedValue(new Error('daemon gone'));
    jest.spyOn(ReadinessStalls.prototype, 'outcome').mockRejectedValue(new Error('no stall table'));
    const { items } = await firstReport(service);
    expect(items.find((item) => item.id === 'paths')).toMatchObject({
      status: 'fail',
      line: 'daemon gone',
      short: 'check failed',
    });
    expect(items.find((item) => item.id === 'stalls')).toMatchObject({
      status: 'warn',
      line: 'no stall table',
      short: 'check failed',
    });
  });

  it('fails below MIN_FREE_GB, warns under one and a half times it, and says the free GB', async () => {
    const low = await itemOf(setup({ MIN_FREE_GB: 10 }, 4 * GB), 'disk');
    expect(low.status).toBe('fail');
    expect(low.line).toContain('4.0 GB free');
    expect((await itemOf(setup({ MIN_FREE_GB: 10 }, 12 * GB), 'disk')).status).toBe('warn');
    expect((await itemOf(setup({ MIN_FREE_GB: 10 }, 15 * GB), 'disk')).status).toBe('ok');
  });

  it('shows the free space and the minimum in the disk line, with no sizes of swarmloop itself', async () => {
    const service = setup({ MIN_FREE_GB: 10 });
    mkdirSync(join(world.dirs[0], 'worktrees', 'run-1'));
    writeFileSync(join(world.dirs[0], 'worktrees', 'run-1', 'file'), Buffer.alloc(2048));

    expect((await itemOf(service, 'disk')).line).toBe('50.0 GB free, a step needs 10 GB (MIN_FREE_GB)');
  });

  it('keeps the last report while a stale one refreshes, one refresh at a time', async () => {
    const service = setup();
    const first = await service.report();
    world.clock.advance(30_000);
    expect(await service.report()).toBe(first);
    expect(world.docker).toHaveBeenCalled();

    const release: (() => void)[] = [];
    world.docker.mockReset();
    world.docker.mockImplementation((args: string[]) =>
      args[0] === 'info' ? new Promise<string>((done) => release.push(() => done(''))) : Promise.resolve(''),
    );
    world.clock.advance(31_000);
    const [a, b] = await Promise.all([service.report(), service.report()]);
    expect(a).toBe(first);
    expect(b).toBe(first);
    const infoCalls = (): number => world.docker.mock.calls.filter(([args]) => (args as string[])[0] === 'info').length;
    expect(infoCalls()).toBe(1);

    // The refresh ends with the time it stamps the report with, after its real file and socket checks: wait for that, not for a number of turns.
    const iso = world.clock.iso.bind(world.clock);
    const nextStamp = (): Promise<void> =>
      new Promise<void>((done) => {
        jest.spyOn(world.clock, 'iso').mockImplementation(() => {
          done();
          return iso();
        });
      });
    const stamped = nextStamp();
    release.splice(0).forEach((done) => done());
    await stamped;
    await new Promise((flushed) => setImmediate(flushed));
    expect(infoCalls()).toBe(1);
    const unchanged = await service.report();
    expect(unchanged).toBe(first);
    expect(unchanged.changedAt).toBe(first.changedAt);
    expect(unchanged.changedAt).not.toBe(world.clock.iso());

    world.docker.mockReset();
    world.docker.mockImplementation((args: string[]) =>
      args[0] === 'info' ? Promise.reject(new Error('no docker')) : Promise.resolve(''),
    );
    world.clock.advance(61_000);
    const changedStamp = nextStamp();
    await service.report();
    await changedStamp;
    await new Promise((flushed) => setImmediate(flushed));
    const changed = await service.report();
    expect(changed.changedAt).toBe(world.clock.iso());
    expect(changed.items.find((each) => each.id === 'docker')?.status).toBe('fail');
  });

  it('answers within a second with no items when a check hangs', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = setup();
      const releases: (() => void)[] = [];
      world.docker.mockImplementation((args: string[]) =>
        args[0] === 'info' ? new Promise<string>((done) => releases.push(() => done(''))) : Promise.resolve(''),
      );
      const answer = service.report();
      await jest.advanceTimersByTimeAsync(1000);
      expect(await answer).toMatchObject({ items: [], changedAt: null });
      releases.forEach((release) => release());
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails for a directory the server cannot write and names chown', async () => {
    const service = setup();
    const home = world.dirs[0];
    chmodSync(join(home, 'data'), 0o500);
    const item = await itemOf(service, 'paths');
    expect(item.status).toBe('fail');
    expect(item.line).toContain(join(home, 'data'));
    expect(item.action).toContain('chown');
    expect(item.short).toBe('not writable');
    chmodSync(join(home, 'data'), 0o700);
  });

  it('reports a busy API port as ours and the stalls of the hour in one report', async () => {
    const busy = await listener(() => ({ status: 503, body: '{"message":"the server is busy"}' }));
    const service = setup({ SWARMLOOP_API_PORT: busy }, 50 * GB, undefined, [
      { startedAt: '2025-12-31T23:30:00.000Z', durationMs: 20_000, kind: 'server-blocked' },
      { startedAt: '2025-12-31T23:45:00.000Z', durationMs: 12_000, kind: 'server-blocked' },
    ]);
    const { items } = await firstReport(service);
    const ports = items.find((item) => item.id === 'ports');
    expect(ports).toMatchObject({ status: 'ok', short: `${busy} · 3921` });
    expect(ports?.line).not.toContain('another process');
    expect(items.find((item) => item.id === 'stalls')).toMatchObject({ status: 'warn', short: '2 stalls an hour' });
  });

  it('fails when the runtime has no model credential, and passes with one', async () => {
    const missing = await itemOf(
      setup({ AGENTS_PLAN: 'claude:m', AGENTS_IMPLEMENT: 'claude:m', AGENTS_REVIEW: 'claude:m' }),
      'model-credential',
    );
    expect(missing).toMatchObject({ status: 'fail', action: 'connect claude in Connections' });
    expect(
      (
        await itemOf(
          setup({
            AGENTS_PLAN: 'claude:m',
            AGENTS_IMPLEMENT: 'claude:m',
            AGENTS_REVIEW: 'claude:m',
            CLAUDE_CODE_OAUTH_TOKEN: 't',
          }),
          'model-credential',
        )
      ).status,
    ).toBe('ok');
    expect((await itemOf(setup({ CURSOR_API_KEY: '' }), 'model-credential')).status).toBe('fail');
  });

  it('checks the credential of every runtime a role names, one line each', async () => {
    expect(await itemOf(setup(), 'model-credential')).toMatchObject({
      status: 'ok',
      line: 'CURSOR_API_KEY is set for cursor',
    });
    const missing = await itemOf(setup({ AGENTS_REVIEW: 'claude:m' }), 'model-credential');
    expect(missing).toMatchObject({
      status: 'fail',
      line: expect.stringContaining(
        'CURSOR_API_KEY is set for cursor; ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN is missing',
      ),
      action: 'connect claude in Connections',
    });
    const set = await itemOf(setup({ AGENTS_SUBTASK_REVIEW: 'claude:m', ANTHROPIC_API_KEY: 'k' }), 'model-credential');
    expect(set).toMatchObject({
      status: 'ok',
      line: 'CURSOR_API_KEY is set for cursor; ANTHROPIC_API_KEY is set for claude',
    });
  });

  describe('watched readiness', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
    afterEach(() => jest.useRealTimers());

    it('sends after a minute only the item that the rebuild changed, with the time the result changed', async () => {
      const watches = new LiveWatches();
      const sent: { part: ReadinessPart }[] = [];
      let wake: (() => void) | null = null;
      watches.connect({
        id: 'a',
        login: 'ann',
        emit: (_event, payload) => {
          sent.push(payload as { part: ReadinessPart });
          wake?.();
        },
      });
      const service = setup({}, 50 * GB, undefined, [], undefined, watches);
      await watches.watch('a', 'readiness', {});
      expect(sent[0].part.items).toEqual({
        items: expect.arrayContaining([expect.objectContaining({ id: 'docker' })]),
      });

      world.docker.mockImplementation((args: string[]) =>
        args[0] === 'info' ? Promise.reject(new Error('no docker')) : Promise.resolve(''),
      );
      const second = new Promise<void>((done) => (wake = done));
      world.clock.advance(60_000);
      await jest.advanceTimersByTimeAsync(60_000);
      await second;

      expect(sent[1].part).toEqual({
        items: {
          changed: [expect.objectContaining({ id: 'docker', status: 'fail' })],
          removed: [],
          order: (sent[0].part.items as { items: ReadinessItem[] }).items.map((each) => each.id),
        },
        changedAt: world.clock.iso(),
      });
      service.onModuleDestroy();
    });
  });

  it('reports an unreachable host within a bounded wait while its calls are retried', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = setup({ GITHUB_TOKEN: 'ghp', GITHUB_BASE_URL: 'https://github.com' });
      global.fetch = jest.fn(async () => {
        throw new TypeError('fetch failed');
      });
      const first = service.report();
      await jest.advanceTimersByTimeAsync(5000);
      await first;
      const item = (await service.report()).items.find((found) => found.id === 'code-host-token');
      expect(item).toMatchObject({ status: 'warn', line: 'GITHUB_TOKEN could not be checked' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('never pulls an image and sends no write across a full report', async () => {
    instantBackoff();
    const service = setup({ GITHUB_TOKEN: 'ghp', GITHUB_BASE_URL: 'https://github.com' });
    await service.report();
    expect(world.docker.mock.calls.flatMap(([args]) => args as string[])).not.toContain('pull');
    expect(world.fetched.every((call) => call.method === 'GET')).toBe(true);
  });
});
