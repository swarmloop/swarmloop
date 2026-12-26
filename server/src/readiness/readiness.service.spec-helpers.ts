import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { ReadinessId, ReadinessItem, ReadinessView } from '../contract/views/readiness';
import { CodeHostRegistry } from '../integrations/code-host/code-host.registry';
import { DiskGuard } from '../pipeline/housekeeping/disk-guard';
import { SandboxService } from '../sandbox/sandbox.service';
import type { ConnectionsService } from '../auth/connections/connections.service';
import type { LiveWatches } from '../live/watch-registry';
import type { ReadinessModelCredential } from './model-credential';
import { ReadinessPaths } from './paths';
import { ReadinessStalls } from './stalls';
import { ReadinessBacklogPass } from './backlog-pass';
import { BacklogPassHealth } from '../pipeline/backlog/scheduling/pass-health';
import { ReadinessService } from './readiness.service';

export const GB = 1024 ** 3;

interface StallRow {
  startedAt: string;
  durationMs: number;
  kind: 'server-blocked' | 'host-paused';
}

/** What the last `setup` built. */
export interface ReadinessWorld {
  dirs: string[];
  docker: jest.Mock;
  fetched: { method: string; url: string }[];
  clock: FakeClock;
  passHealth: BacklogPassHealth;
  sandbox: SandboxService;
  config: AppConfig;
}

/** Registers the hooks of a readiness spec in the describe that calls it, and gives back what the tests share. */
export function readinessWorld() {
  const original = global.fetch;
  const dirs: string[] = [];
  const servers: Server[] = [];
  let freePort = 0;
  /** What the last `setup` built, for the tests that look at the docker mock, the clock or the calls that left. */
  const world = { dirs } as ReadinessWorld;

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
    const config = new AppConfig(
      testEnv({ SWARMLOOP_ROOT: home, SWARMLOOP_API_PORT: freePort, CURSOR_API_KEY: 'key', ...env }),
    );
    const docker = jest.fn(async () => '');
    const sandbox = new SandboxService();
    sandbox.useDocker(docker);
    const disk = new DiskGuard(config, {} as never, sandbox, {} as never);
    disk.useFreeBytes(async () => free);
    const fetched: { method: string; url: string }[] = [];
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
      fetched.push({ method: init?.method ?? 'GET', url: String(url) });
      if (String(url).startsWith('http://127.0.0.1')) {
        return original(url, init);
      }
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const clock = new FakeClock();
    const hosts = CodeHostRegistry.create(config.env, clock);
    const stalls = new ReadinessStalls(
      { since: async (iso: string) => stallRows.filter((row) => row.startedAt >= iso) } as never,
      clock,
    );
    const folders = new ReadinessPaths(config, sandbox);
    const passHealth = new BacklogPassHealth(clock);
    Object.assign(world, { docker, sandbox, config, clock, passHealth, fetched });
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
  function remote(): ReadinessWorld['fetched'] {
    return world.fetched.filter((call) => !call.url.startsWith('http://127.0.0.1'));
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
  return { world, setup, remote, firstReport, itemOf, listener };
}
