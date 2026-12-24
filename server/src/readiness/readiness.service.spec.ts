import 'reflect-metadata';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { ReadinessId, ReadinessItem, ReadinessPart, ReadinessView } from '../contract/views/readiness';
import { instantBackoff } from '../integrations/instant-backoff.spec-helpers';
import { runtimeFor } from '../integrations/agent-runtime/agent-runtime.registry';
import { CodeHostRegistry } from '../integrations/code-host/code-host.registry';
import { DiskGuard } from '../pipeline/housekeeping/disk-guard';
import { imageName } from '../sandbox/images/image-resolver';
import { SandboxService } from '../sandbox/sandbox.service';
import { PersonalCredentials } from '../auth/tokens/personal-credentials.service';
import { SecretBox } from '../auth/tokens/secret-box';
import { IntegrationSecretRepository } from '../history/accounts/integration-secret.repository';
import { repositoryDatabase } from '../history/repository.spec-helpers';
import { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { fakeConnection } from '../testing/fakes/fake-connection';
import { LiveWatches } from '../live/watch-registry';
import { ReadinessModelCredential } from './model-credential';
import type { ConnectionsService } from '../auth/connections/connections.service';
import { ReadinessPaths } from './paths';
import { ReadinessStalls } from './stalls';
import { ReadinessBacklogPass } from './backlog-pass';
import { BacklogPassHealth } from '../pipeline/backlog/scheduling/pass-health';
import { ReadinessService } from './readiness.service';

const GB = 1024 ** 3;

interface StallRow {
  startedAt: string;
  durationMs: number;
  kind: 'server-blocked' | 'host-paused';
}

describe('ReadinessService', () => {
  const original = global.fetch;
  const dirs: string[] = [];
  const servers: Server[] = [];
  let docker: jest.Mock;
  let freePort = 0;
  let fetched: { method: string; url: string }[];
  let clock: FakeClock;
  let passHealth: BacklogPassHealth;
  let sandbox: SandboxService;
  let config: AppConfig;

  /** A port nothing listens on: one that was just given back. */
  beforeAll(async () => {
    const server = createServer();
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    freePort = (server.address() as AddressInfo).port;
    await new Promise((done) => server.close(done));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    global.fetch = original;
    for (const dir of dirs.splice(0)) {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });

  /** A server whose `data/` and `worktrees/` live in a temp directory, with every check green unless a case changes it. */
  function setup(
    env: Partial<SwarmloopEnv> = {},
    free = 50 * GB,
    person?: (config: AppConfig) => ReadinessModelCredential,
    stallRows: StallRow[] = [],
    connections?: ConnectionsService,
    watches?: LiveWatches,
  ): ReadinessService {
    const home = mkdtempSync(join(tmpdir(), 'readiness-'));
    dirs.push(home);
    mkdirSync(join(home, 'data'));
    mkdirSync(join(home, 'worktrees'));
    config = new AppConfig(
      testEnv({ SWARMLOOP_ROOT: home, SWARMLOOP_API_PORT: freePort, CURSOR_API_KEY: 'key', ...env }),
    );
    docker = jest.fn(async () => '');
    sandbox = new SandboxService();
    sandbox.useDocker(docker);
    const disk = new DiskGuard(config, {} as never, sandbox, {} as never);
    disk.useFreeBytes(async () => free);
    fetched = [];
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
      fetched.push({ method: init?.method ?? 'GET', url: String(url) });
      if (String(url).startsWith('http://127.0.0.1')) {
        return original(url, init);
      }
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    clock = new FakeClock();
    const hosts = CodeHostRegistry.create(config.env, clock);
    const stalls = new ReadinessStalls(
      { since: async (iso: string) => stallRows.filter((row) => row.startedAt >= iso) } as never,
      clock,
    );
    const folders = new ReadinessPaths(config, sandbox);
    passHealth = new BacklogPassHealth(clock);
    return new ReadinessService(
      config,
      sandbox,
      disk,
      hosts,
      clock,
      folders,
      connections,
      person?.(config),
      stalls,
      new ReadinessBacklogPass(passHealth),
      watches,
    );
  }

  /** The calls that left for a code host. The port probes stay on this machine. */
  function remote(): typeof fetched {
    return fetched.filter((call) => !call.url.startsWith('http://127.0.0.1'));
  }

  /** The first report, with fake timers so that its 1 s wait cannot run out on a busy machine. */
  async function firstReport(service: ReadinessService): Promise<ReadinessView> {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      return await service.report();
    } finally {
      jest.useRealTimers();
    }
  }

  async function itemOf(service: ReadinessService, id: ReadinessId): Promise<ReadinessItem> {
    const found = (await firstReport(service)).items.find((item) => item.id === id);
    if (!found) {
      throw new Error(`no ${id} item`);
    }
    return found;
  }

  /** A local listener that answers 200 with a string, or with the status and body a handler gives. */
  async function listener(handler: (url: string) => string | { status: number; body: string }): Promise<number> {
    const server = createServer((request, response) => {
      const answer = handler(request.url ?? '');
      response.statusCode = typeof answer === 'string' ? 200 : answer.status;
      response.end(typeof answer === 'string' ? answer : answer.body);
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    return (server.address() as AddressInfo).port;
  }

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

  it("shows Docker's CPUs and memory once docker has answered with them", async () => {
    const service = setup();
    docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 16750372454\n' : ''));
    await sandbox.machine();
    expect((await itemOf(service, 'docker')).line).toBe('8 CPUs · 15.6 GB · up to 3 checks at once (CHECKS_PARALLEL)');
  });

  it("names Docker's CPUs and CHECKS_PARALLEL in the docker line", async () => {
    const five = setup({ CHECKS_PARALLEL: 5 });
    docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await sandbox.machine();
    expect((await itemOf(five, 'docker')).line).toBe('8 CPUs · 23.4 GB · up to 5 checks at once (CHECKS_PARALLEL)');
    const one = setup({ CHECKS_PARALLEL: 1 });
    docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await sandbox.machine();
    expect((await itemOf(one, 'docker')).line).toBe('8 CPUs · 23.4 GB · up to 1 check at once (CHECKS_PARALLEL)');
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

  it('cuts the docker short without the CHECKS_PARALLEL note, and says not running when docker is down', async () => {
    const service = setup({ CHECKS_PARALLEL: 3 });
    docker.mockImplementation(async (args: string[]) => (args.includes('--format') ? '8 25125558681\n' : ''));
    await sandbox.machine();
    expect((await itemOf(service, 'docker')).short).toBe('8 CPUs · 23 GB');
    const down = setup();
    docker.mockRejectedValue(new Error('no docker'));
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
    passHealth.failed(new Error('record.proof.join is not a function\n    at x'));
    const id = passHealth.current()?.errorId;
    expect(await itemOf(failing, 'backlog-pass')).toMatchObject({
      status: 'warn',
      line: `The backlog pass fails since ${clock.iso()}: record.proof.join is not a function (${id})`,
      short: 'pass fails',
    });

    const healed = setup();
    passHealth.failed(new Error('x'));
    passHealth.succeeded();
    expect(await itemOf(healed, 'backlog-pass')).toMatchObject({ status: 'ok' });
  });

  it('does not start a version probe when Docker info fails', async () => {
    const service = setup();
    let versionStarted = false;
    docker.mockImplementation(async (args: string[]) => {
      if (args[0] === 'info') throw new Error('Docker unavailable');
      if (args[0] === 'version') versionStarted = true;
      return '';
    });
    expect(await itemOf(service, 'docker')).toMatchObject({ status: 'fail', line: 'docker is not running' });
    expect(versionStarted).toBe(false);
  });

  it('fails when the Docker Engine is older than 26 and passes with 26', async () => {
    const older = setup();
    docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? '25.0.3\n' : ''));
    const old = await itemOf(older, 'docker');
    expect(old.status).toBe('fail');
    expect(old.line).toContain('25.0.3');
    expect(old.line).toContain('Engine 26');
    expect(old.action).toBe('update Docker to Engine 26 or newer');
    expect(old.short).toBe('too old');
    const current = setup();
    docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? '26.1.4\n' : ''));
    expect((await itemOf(current, 'docker')).status).toBe('ok');
    const unknown = setup();
    docker.mockImplementation(async (args: string[]) => (args[0] === 'version' ? 'n/a' : ''));
    expect(await itemOf(unknown, 'docker')).toMatchObject({ status: 'ok', line: 'docker answers' });
  });

  it('names the volumes the server keeps its worktrees and checkouts in', async () => {
    const checkouts = join(realpathSync(tmpdir()), 'readiness-checkouts');
    const service = setup({ CHECKOUTS_ROOT: checkouts });
    const worktrees = join(realpathSync(dirs[0]), 'worktrees');
    const mounts = [
      { Type: 'volume', Name: 'swarmloop-worktrees', Destination: worktrees },
      { Type: 'volume', Name: 'swarmloop-checkouts', Destination: checkouts },
    ];
    docker.mockImplementation(async (args: string[]) => (args[0] === 'inspect' ? JSON.stringify(mounts) : ''));
    const item = await itemOf(service, 'paths');
    expect(item.status).toBe('ok');
    expect(item.line).toContain(`${worktrees} is volume swarmloop-worktrees for the daemon`);
    expect(item.line).toContain(`${checkouts} is volume swarmloop-checkouts for the daemon`);
  });

  it('fails when docker is down', async () => {
    const service = setup();
    docker.mockRejectedValue(new Error('Cannot connect to the Docker daemon'));
    const item = await itemOf(service, 'docker');
    expect(item.status).toBe('fail');
    expect(item.action).toBe('start Docker or mount the Docker socket');
  });

  it('fails when an image is missing and says compose pulls it', async () => {
    const service = setup();
    docker.mockRejectedValue(new Error('No such image'));
    const item = await itemOf(service, 'images');
    expect(item).toMatchObject({ status: 'fail', action: expect.stringContaining('docker compose up -d') });
    expect(item.line).toContain(imageName('agent-cursor'));
    expect(item.line).toContain(imageName('egress'));
    expect(item.short).toMatch(/^\d+ missing$/);
  });

  it('says check failed for a check that throws, in the build and in the stalls item', async () => {
    const service = setup();
    jest.spyOn(sandbox, 'daemonPlace').mockRejectedValue(new Error('daemon gone'));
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
    mkdirSync(join(dirs[0], 'worktrees', 'run-1'));
    writeFileSync(join(dirs[0], 'worktrees', 'run-1', 'file'), Buffer.alloc(2048));

    expect((await itemOf(service, 'disk')).line).toBe('50.0 GB free, a step needs 10 GB (MIN_FREE_GB)');
  });

  it('keeps the last report while a stale one refreshes, one refresh at a time', async () => {
    const service = setup();
    const first = await service.report();
    clock.advance(30_000);
    expect(await service.report()).toBe(first);
    expect(docker).toHaveBeenCalled();

    const release: (() => void)[] = [];
    docker.mockReset();
    docker.mockImplementation((args: string[]) =>
      args[0] === 'info' ? new Promise<string>((done) => release.push(() => done(''))) : Promise.resolve(''),
    );
    clock.advance(31_000);
    const [a, b] = await Promise.all([service.report(), service.report()]);
    expect(a).toBe(first);
    expect(b).toBe(first);
    const infoCalls = (): number => docker.mock.calls.filter(([args]) => (args as string[])[0] === 'info').length;
    expect(infoCalls()).toBe(1);

    // The refresh ends with the time it stamps the report with, after its real file and socket checks: wait for that, not for a number of turns.
    const iso = clock.iso.bind(clock);
    const nextStamp = (): Promise<void> =>
      new Promise<void>((done) => {
        jest.spyOn(clock, 'iso').mockImplementation(() => {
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
    expect(unchanged.changedAt).not.toBe(clock.iso());

    docker.mockReset();
    docker.mockImplementation((args: string[]) =>
      args[0] === 'info' ? Promise.reject(new Error('no docker')) : Promise.resolve(''),
    );
    clock.advance(61_000);
    const changedStamp = nextStamp();
    await service.report();
    await changedStamp;
    await new Promise((flushed) => setImmediate(flushed));
    const changed = await service.report();
    expect(changed.changedAt).toBe(clock.iso());
    expect(changed.items.find((each) => each.id === 'docker')?.status).toBe('fail');
  });

  it('answers within a second with no items when a check hangs', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = setup();
      const releases: (() => void)[] = [];
      docker.mockImplementation((args: string[]) =>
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
    const home = dirs[0];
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

      docker.mockImplementation((args: string[]) =>
        args[0] === 'info' ? Promise.reject(new Error('no docker')) : Promise.resolve(''),
      );
      const second = new Promise<void>((done) => (wake = done));
      clock.advance(60_000);
      await jest.advanceTimersByTimeAsync(60_000);
      await second;

      expect(sent[1].part).toEqual({
        items: {
          changed: [expect.objectContaining({ id: 'docker', status: 'fail' })],
          removed: [],
          order: (sent[0].part.items as { items: ReadinessItem[] }).items.map((each) => each.id),
        },
        changedAt: clock.iso(),
      });
      service.onModuleDestroy();
    });
  });

  describe('model credential of a person', () => {
    const CLAUDE = {
      AGENTS_PLAN: 'claude:m',
      AGENTS_IMPLEMENT: 'claude:m',
      AGENTS_REVIEW: 'claude:m',
      CURSOR_API_KEY: '',
    };

    /** A service whose person view reads a real store on the same config as the service. */
    async function withPerson(
      env: Partial<SwarmloopEnv>,
      body: (service: ReadinessService, store: PersonalCredentials, settings: UserSettingRepository) => Promise<void>,
    ): Promise<void> {
      const db = await repositoryDatabase();
      try {
        let store!: PersonalCredentials;
        const settings = db.app.get(UserSettingRepository);
        const service = setup(env, 50 * GB, (own) => {
          store = new PersonalCredentials(db.app.get(IntegrationSecretRepository), new SecretBox('k'), clock, own);
          return new ReadinessModelCredential(own, store, settings);
        });
        await body(service, store, settings);
      } finally {
        await db.close();
      }
    }

    const credentialOf = async (service: ReadinessService, login: string | null) =>
      (await service.report(login)).items.find((item) => item.id === 'model-credential');

    it('links a missing runtime to its card', async () => {
      expect(await itemOf(setup(CLAUDE), 'model-credential')).toMatchObject({
        status: 'fail',
        link: '/connections#claude',
      });
    });

    it('is ok with nothing to do when the person connected the runtime', () =>
      withPerson(CLAUDE, async (service, store) => {
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);
        expect(await credentialOf(service, 'alice')).toMatchObject({ status: 'ok', action: 'nothing to do' });
      }));

    describe('when the agents name a level and the model list of their runtime is not loaded', () => {
      const LEVELS = {
        AGENTS_PLAN: 'cursor:grok-4.7:high',
        AGENTS_IMPLEMENT: 'cursor:grok-4.7:high',
        AGENTS_REVIEW: 'cursor:grok-4.7:high',
        CURSOR_API_KEY: '',
      };

      it('names the missing runtime and links its card, for a person and for the server', () =>
        withPerson(LEVELS, async (service) => {
          expect(runtimeFor('cursor').listLoaded()).toBe(false);
          expect(await credentialOf(service, 'alice')).toMatchObject({
            status: 'fail',
            line: expect.stringContaining('cursor has no credential for you'),
            link: '/connections#cursor',
          });
          expect(await credentialOf(service, null)).toMatchObject({
            status: 'fail',
            line: 'CURSOR_API_KEY is missing',
            link: '/connections#cursor',
          });
        }));

      it('is ok once the person connected the runtime', () =>
        withPerson(LEVELS, async (service, store) => {
          const cursor = fakeConnection({ id: 'cursor', fields: ['CURSOR_API_KEY'] });
          await store.store(cursor, 'alice', { CURSOR_API_KEY: 'crsr-alice-1234' }, null);
          expect(await credentialOf(service, 'alice')).toMatchObject({ status: 'ok' });
        }));
    });

    it("moves a person's time when their own credential changes, for every later read, and no one else's", () =>
      withPerson(CLAUDE, async (service, store) => {
        const first = await service.report('alice');
        await service.report('bob');
        clock.advance(30_000);
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);

        const changed = await service.report('alice');
        expect(changed.changedAt).toBe(clock.iso());
        expect(changed.changedAt).not.toBe(first.changedAt);

        clock.advance(10_000);
        expect((await service.report('alice')).changedAt).toBe(changed.changedAt);
        expect((await service.report('bob')).changedAt).toBe(first.changedAt);
      }));

    it('tells a person with no connection which runtime is missing, and keeps env views env-only', () =>
      withPerson(CLAUDE, async (service, store) => {
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);
        expect(await credentialOf(service, 'bob')).toMatchObject({
          status: 'fail',
          line: expect.stringContaining('claude has no credential for you'),
          link: '/connections#claude',
        });
        expect(await credentialOf(service, 'machine')).toMatchObject({ status: 'fail' });
        expect(await credentialOf(service, null)).toMatchObject({ status: 'fail' });
        expect((await itemOf(service, 'model-credential')).status).toBe('fail');
      }));

    it("checks the runtimes of the person's saved agents, else the env lists", () =>
      withPerson({ ...CLAUDE, CURSOR_API_KEY: 'key' }, async (service, _store, settings) => {
        expect(await credentialOf(service, 'carol')).toMatchObject({ status: 'fail' });
        await settings.save('carol', { agents: { main: { plan: [{ runtime: 'cursor', model: 'm' }] } } });
        expect(await credentialOf(service, 'carol')).toMatchObject({ status: 'fail' });
        const all = { plan: [{ runtime: 'cursor', model: 'm' }], implement: [{ runtime: 'cursor', model: 'm' }] };
        await settings.save('dana', {
          agents: {
            main: { ...all, review: [{ runtime: 'cursor', model: 'm' }] },
            subtask: { ...all, review: [{ runtime: 'cursor', model: 'm' }] },
          },
        });
        expect(await credentialOf(service, 'dana')).toMatchObject({
          status: 'ok',
          line: 'CURSOR_API_KEY is set for cursor',
          short: 'cursor',
        });
      }));
  });

  describe('code host token', () => {
    function answering(status: number): void {
      global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
        fetched.push({ method: init?.method ?? 'GET', url: String(url) });
        return {
          status,
          ok: status < 300,
          url: String(url),
          headers: { get: () => 'application/json' },
          arrayBuffer: async () => Buffer.from('{}'),
        };
      }) as unknown as typeof fetch;
    }

    const github = { GITHUB_BASE_URL: 'https://github.com', GITHUB_TOKEN: 'ghp' };

    it('warns when no token is set, without calling a host', async () => {
      const item = await itemOf(setup(), 'code-host-token');
      expect(item).toMatchObject({
        status: 'warn',
        action: 'Connect GitHub or GitLab in Connections to publish',
        link: '/connections',
        short: 'not set',
      });
      expect(remote()).toEqual([]);
    });

    it('says a person is connected when no token is set but someone connected', async () => {
      const connected = { anyConnected: async () => true } as ConnectionsService;
      const service = setup({}, 50 * GB, undefined, [], connected);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({ status: 'ok', short: 'connected' });
    });

    it('is ok when the host accepts the token, with one GET and nothing else', async () => {
      const service = setup(github);
      answering(200);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({ status: 'ok', short: 'github' });
      expect(remote()).toEqual([{ method: 'GET', url: 'https://api.github.com/user' }]);
    });

    it('fails when the host rejects the token', async () => {
      const service = setup(github);
      answering(401);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({
        status: 'fail',
        line: 'GITHUB_TOKEN was rejected',
        short: 'github',
      });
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
    expect(docker.mock.calls.flatMap(([args]) => args as string[])).not.toContain('pull');
    expect(fetched.every((call) => call.method === 'GET')).toBe(true);
  });
});
