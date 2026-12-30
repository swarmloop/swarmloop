import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { CheckCommandEntity } from '../../../history/entities';
import type { CheckNetwork } from '../../../sandbox/containers/check-network';
import type { Egress } from '../../../sandbox/containers/egress';
import { RendererUnavailable } from '../../../sandbox/render/renderer-unavailable';
import { git } from '../../../testing/git-fixture';
import { ServicesFailed } from '../../services/failed';
import type { ServicesScope } from '../../services/with-services';
import type { ScreensConfig } from '../../image/manifest-types';
import type { ServeDeps, Served } from '../../screens/serve-container';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../../project/types';
import { runBrowserCheck, type BrowserCheckDeps } from './check-run';
import { captureTree } from '../../../git/worktree-tree';
import { withBrowserEndpoint } from './cdp-endpoint';

const serveLog = jest.fn();
let serveFails: string | null = null;
const served: ServeDeps[] = [];

jest.mock('../../screens/serve-container', () => ({
  serveOn: async (network: CheckNetwork, deps: ServeDeps, use: (app: Served) => Promise<unknown>) => {
    served.push(deps);
    if (serveFails !== null) {
      return { ok: false, log: serveFails };
    }
    const app: Served = {
      address: `10.1.${served.length}.2`,
      base: `http://10.1.${served.length}.2:3000/`,
      exec: async () => ({ exitCode: 0, tail: '' }),
      log: () => 'serve log',
      session: { containerPath: '/tmp/session.json', hostPath: '/nowhere' },
    };
    serveLog(network.name);
    return { ok: true, value: await use(app) };
  },
}));

const screens: ScreensConfig = {
  serve: 'npm run serve',
  url: 'http://localhost:3000',
  pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
  hosts: ['fonts.example.com', 'localhost'],
};

const launchOfServices = {
  hosts: ['db', '10.1.1.1'],
  env: [{ name: 'SWARMLOOP_SERVICES_URL', value: 'http://10.1.1.1:9223' }],
  volumes: [],
};

function setup(
  options: {
    down?: string | null;
    renderer?: 'down';
    /** The project names the service `db` in its head: it starts at these addresses, or fails with this error. */
    services?: { addresses?: string[]; failure?: ServicesFailed; use?: Record<string, object> };
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'browser-check-'));
  const doors: { door: string; target: string; released: boolean }[] = [];
  const contexts: { request: Parameters<BrowserCheckDeps['renderer']['openCheckBrowser']>[0]; target: string }[] = [];
  const networks: string[] = [];
  const started: Parameters<NonNullable<BrowserCheckDeps['services']>['withServices']>[0][] = [];
  mkdirSync(join(root, 'web'));
  git(join(root, 'web'), ['init', '-q']);
  const egress = {
    openCdpDoor: async (door: { door: string; target: string }) => {
      const entry = { ...door, released: false };
      doors.push(entry);
      return {
        release: () => {
          entry.released = true;
        },
      };
    },
  } as unknown as Egress;
  const deps: BrowserCheckDeps = {
    root,
    clock: new FakeClock(),
    sandbox: {} as BrowserCheckDeps['sandbox'],
    halted: (key) => key === 'r1',
    networks: {
      withNetwork: async (_key, _runtime, use) => {
        const name = `swarmloop-check-r1-${networks.length + 1}`;
        networks.push(name);
        const number = networks.length;
        const network: CheckNetwork = {
          name,
          egress,
          addressOf: async () => '10.1.0.9',
          egressAddress: async () => `10.1.${number}.1`,
        };
        return use(network);
      },
    },
    services: options.services && {
      withServices: async <T>(
        input: (typeof started)[number],
        use: (scope: ServicesScope | undefined) => Promise<T>,
      ) => {
        started.push(input);
        if (options.services?.failure) {
          throw options.services.failure;
        }
        return use({ addresses: options.services?.addresses ?? [], launch: launchOfServices });
      },
    },
    renderer: {
      openCheckBrowser: async (request, use) => {
        if (options.renderer === 'down') {
          throw new RendererUnavailable('connection refused');
        }
        const target = `198.19.0.4:${9000 + contexts.length}`;
        contexts.push({ request, target });
        return use({ target });
      },
      stillDown: async () => options.down ?? null,
    },
  };
  /** A repository whose run commits `config` as its `screens`, on top of a base whose stored record names `base`. */
  const repo = (
    config: Partial<ScreensConfig> | null = screens,
    index = 0,
    base: Partial<ScreensConfig> | null = config,
  ): CheckedRepo => {
    const mount = { hostPath: join(root, 'web'), containerPath: '/work' };
    const manifest = { version: 1, image: 'img', ...(config ? { screens: config } : {}) };
    writeFileSync(join(mount.hostPath, '.swarmloop.json'), JSON.stringify(manifest));
    git(mount.hostPath, ['add', '.swarmloop.json']);
    git(mount.hostPath, [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '--allow-empty',
      '-q',
      '-m',
      'manifest',
    ]);
    const row = { commandIndex: index, command: 'npx e2e run', attemptId: 'att-1' } as CheckCommandEntity;
    return {
      mount,
      prepared: {
        launch: { image: 'img' },
        record: { repo: 'web', config: { checks: [], ...(base ? { screens: base } : {}) } },
        origins: [],
        ...(options.services
          ? {
              services: {
                config: { compose: 'compose.yaml', use: options.services?.use ?? { db: {} } },
                commit: 'c'.repeat(40),
              },
            }
          : {}),
      },
      fingerprint: 'f',
      rows: [row],
      results: [],
    } as unknown as CheckedRepo;
  };
  const input = { key: 'r1', step: 'checks', mounts: [], runtime: 'codex', attempt: 4 } as unknown as EnvironmentInput;
  const entryOf = (index = 0) => ({
    row: { commandIndex: index, command: 'npx e2e run', attemptId: 'att-1' } as CheckCommandEntity,
    check: { run: 'npx e2e run', browser: true },
  });
  return { deps, repo, input, entryOf, doors, contexts, networks, started };
}

const passed: CheckOutcome = { exitCode: 0, tail: 'ok' };

describe('runBrowserCheck', () => {
  beforeEach(() => {
    serveFails = null;
    served.length = 0;
  });

  it('launches the check on its network with the browser and the app it is given', async () => {
    const { deps, repo, input, entryOf, contexts } = setup();
    const launches: unknown[] = [];
    const result = await runBrowserCheck(deps, input, repo(), entryOf(), async (launch) => {
      launches.push(launch);
      return passed;
    });
    expect(launches).toEqual([
      {
        network: 'swarmloop-check-r1-1',
        env: [
          { name: 'SWARMLOOP_CDP_URL', value: 'http://10.1.1.1:9222' },
          { name: 'SWARMLOOP_APP_URL', value: 'http://10.1.1.2:3000/' },
        ],
      },
    ]);
    expect(contexts).toHaveLength(1);
    expect(result).toEqual(passed);
  });

  it("serves the app in the check's place on its cores, and in no place without one", async () => {
    const { deps, repo, input, entryOf } = setup();
    const cpuSlice = { cores: [2, 3] };
    await runBrowserCheck(deps, input, repo(), { ...entryOf(), place: 2, cpuSlice }, async () => passed);
    expect(served[0]?.checkPlace).toEqual({ place: 2, cpuSlice });
    await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
    expect(served[1]?.checkPlace).toBeUndefined();
  });

  describe("with the project's services", () => {
    const services = { addresses: ['10.1.1.5'] };

    it('starts them on the network of the check, at its cores, and serves the app beside them', async () => {
      const { deps, repo, input, entryOf, started } = setup({ services });
      const cpuSlice = { cores: [2, 3] };
      await runBrowserCheck(deps, input, repo(), { ...entryOf(), cpuSlice }, async () => passed);
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        key: 'r1',
        step: 'checks',
        attemptId: 'att-1',
        services: { compose: 'compose.yaml', use: { db: {} } },
        repo: { commit: 'c'.repeat(40) },
        served: { cpuSlice },
        network: { name: 'swarmloop-check-r1-1' },
      });
      expect(served[0]?.services).toEqual(['db']);
    });

    it('asks for only the services its entry lists, and names to the app only those that started', async () => {
      const { deps, repo, input, entryOf, started } = setup({ services: { use: { db: {}, cache: {} } } });
      const check = { run: 'npx e2e run', browser: true, services: ['db'] };
      await runBrowserCheck(deps, input, repo(), { ...entryOf(), check }, async () => passed);
      expect(started[0]?.selected).toEqual(['db']);
      expect(served[0]?.services).toEqual(['db']);
    });

    it('leases the addresses of the services to the browser after the app', async () => {
      const { deps, repo, input, entryOf, contexts } = setup({ services });
      await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
      expect(contexts[0].request.hosts.slice(0, 2)).toEqual(['10.1.1.2', '10.1.1.5']);
      expect(contexts[0].request.hosts).toContain('fonts.example.com');
    });

    it('keeps the browser door, the network and the two variables, and adds the services to the launch', async () => {
      const { deps, repo, input, entryOf } = setup({ services });
      const launches: unknown[] = [];
      await runBrowserCheck(deps, input, repo(), entryOf(), async (launch) => {
        launches.push(launch);
        return passed;
      });
      expect(launches).toEqual([
        {
          network: 'swarmloop-check-r1-1',
          env: [
            { name: 'SWARMLOOP_CDP_URL', value: 'http://10.1.1.1:9222' },
            { name: 'SWARMLOOP_APP_URL', value: 'http://10.1.1.2:3000/' },
          ],
          services: launchOfServices,
        },
      ]);
    });

    it('is a failed check with the message of a service that does not start, and opens no browser', async () => {
      const failure = new ServicesFailed('service db did not start:\nboom');
      const { deps, repo, input, entryOf, contexts } = setup({ services: { ...services, failure } });
      const run = jest.fn();
      const result = await runBrowserCheck(deps, input, repo(), entryOf(), run);
      expect(result.exitCode).toBe(1);
      expect(result.tail).toContain('service db did not start:\nboom');
      expect(result.servicesFailed).toBe('compose.yaml');
      expect(run).not.toHaveBeenCalled();
      expect(contexts).toEqual([]);
      expect(served).toEqual([]);
    });

    it('marks a services failure with the service that did not start', async () => {
      const failure = new ServicesFailed('service db did not start:\nboom', 'db');
      const { deps, repo, input, entryOf } = setup({ services: { ...services, failure } });
      const result = await runBrowserCheck(deps, input, repo(), entryOf(), jest.fn());
      expect(result.servicesFailed).toBe('db');
    });

    it('serves the app alone when the project names none', async () => {
      const { deps, repo, input, entryOf, started } = setup();
      await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
      expect(started).toEqual([]);
      expect(served[0]?.services).toBeUndefined();
    });
  });

  it('leases the app and the allowed screens hosts to the browser', async () => {
    const { deps, repo, input, entryOf, contexts } = setup();
    await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
    const hosts = contexts[0].request.hosts;
    expect(hosts[0]).toBe('10.1.1.2');
    expect(hosts).toContain('fonts.example.com');
    expect(hosts).not.toContain('localhost');
  });

  it("serves the app with the run's own screens.build and screens.serve, not the base's", async () => {
    const { deps, repo, input, entryOf } = setup();
    const own = { ...screens, build: 'next build', serve: 'next start' };
    const result = await runBrowserCheck(
      deps,
      input,
      repo(own, 0, { ...screens, serve: 'next build && next start' }),
      entryOf(),
      async () => passed,
    );
    expect(served[0]?.screens.build).toBe('next build');
    expect(served[0]?.screens.serve).toBe('next start');
    expect(result.exitCode).toBe(0);
  });

  it("needs screens when the run's own manifest names none, even if the base's record does", async () => {
    const { deps, repo, input, entryOf } = setup();
    const run = jest.fn();
    const result = await runBrowserCheck(deps, input, repo(null, 0, screens), entryOf(), run);
    expect(result.exitCode).toBe(1);
    expect(result.tail).toContain('a browser check needs `screens` in .swarmloop.json');
    expect(served).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('serves the screens of the last commit whose manifest parses, when the head commit breaks the file', async () => {
    const { deps, repo, input, entryOf } = setup();
    const checked = repo(screens);
    const web = checked.mount.hostPath;
    writeFileSync(join(web, '.swarmloop.json'), '{"version": 1,\n');
    git(web, ['add', '.swarmloop.json']);
    git(web, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'broken edit']);
    const result = await runBrowserCheck(deps, input, checked, entryOf(), async () => passed);
    expect(result.exitCode).toBe(0);
    expect(served[0]?.screens.serve).toBe(screens.serve);
  });

  it('serves the uncommitted screens of the tree the visit captured, not an edit made after it', async () => {
    const { deps, repo, input, entryOf } = setup();
    const checked = repo();
    const web = checked.mount.hostPath;
    const manifestWith = (serve: string) =>
      JSON.stringify({ version: 1, image: 'img', screens: { ...screens, serve } });
    writeFileSync(join(web, '.swarmloop.json'), manifestWith('next start'));
    const captured = await captureTree(web);
    if (!captured) {
      throw new Error('the repository has no tree to capture');
    }
    checked.prepared.head = { config: null, tree: captured.tree };
    writeFileSync(join(web, '.swarmloop.json'), manifestWith('next dev'));
    const result = await runBrowserCheck(deps, input, checked, entryOf(), async () => passed);
    expect(result.exitCode).toBe(0);
    expect(served[0]?.screens.serve).toBe('next start');
  });

  it('gives two checks at once two networks, two doors and two contexts', async () => {
    const { deps, repo, input, entryOf, doors, contexts, networks } = setup();
    const run = (index: number) =>
      runBrowserCheck(deps, input, repo(screens, index), entryOf(index), async () => passed);
    await Promise.all([run(0), run(1)]);
    expect(new Set(networks).size).toBe(2);
    expect(new Set(doors.map((door) => door.door)).size).toBe(2);
    expect(new Set(doors.map((door) => door.target)).size).toBe(2);
    expect(new Set(contexts.map((context) => context.target)).size).toBe(2);
    expect(new Set(served.map((deps) => deps.input.step))).toEqual(new Set(['checks-0', 'checks-1']));
    expect(doors.every((door) => door.released)).toBe(true);
  });

  it('hands the app it serves the stop signal of the run, so a build a person stops is not taken for a memory-cap kill', async () => {
    const { deps, repo, input, entryOf } = setup();
    await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
    expect(served[0]?.halted('r1')).toBe(true);
    expect(served[0]?.halted('r2')).toBe(false);
  });

  it('fails with the serve log when the app does not come up, and starts no command', async () => {
    const { deps, repo, input, entryOf, contexts } = setup();
    serveFails = 'the serve command exited (exit 1) before the app answered';
    const run = jest.fn();
    const result = await runBrowserCheck(deps, input, repo(), entryOf(), run);
    expect(result.exitCode).toBe(1);
    expect(result.tail).toContain(serveFails);
    expect(run).not.toHaveBeenCalled();
    expect(contexts).toEqual([]);
  });

  it('reports the renderer as down instead of a failure when a failed run finds it gone', async () => {
    const { deps, repo, input, entryOf } = setup({ down: 'connection refused' });
    const result = await runBrowserCheck(deps, input, repo(), entryOf(), async () => ({ exitCode: 1, tail: 'red' }));
    expect(result.rendererDown).toBe('connection refused');
  });

  it('does not ask the renderer after a pass', async () => {
    const { deps, repo, input, entryOf } = setup({ down: 'connection refused' });
    expect((await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed)).rendererDown).toBeUndefined();
  });

  it('lets a renderer that cannot be reached end the call as a wait', async () => {
    const { deps, repo, input, entryOf } = setup({ renderer: 'down' });
    await expect(runBrowserCheck(deps, input, repo(), entryOf(), async () => passed)).rejects.toBeInstanceOf(
      RendererUnavailable,
    );
  });
});

describe('withBrowserEndpoint', () => {
  function networkWith(openCdpDoor: (door: { door: string; target: string }) => Promise<{ release(): void }>) {
    return { egress: { openCdpDoor } as unknown as Egress, egressAddress: async () => '10.9.0.1' };
  }

  it('releases the door when the use throws', async () => {
    const release = jest.fn();
    const network = networkWith(async () => ({ release }));
    await expect(
      withBrowserEndpoint(network, '198.19.0.4:9001', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('opens the door of the network address for the target', async () => {
    const opened: unknown[] = [];
    const network = networkWith(async (door) => {
      opened.push(door);
      return { release: () => undefined };
    });
    const url = await withBrowserEndpoint(network, '198.19.0.4:9001', async (cdpUrl) => cdpUrl);
    expect(opened).toEqual([{ door: '10.9.0.1', target: '198.19.0.4:9001' }]);
    expect(url).toBe('http://10.9.0.1:9222');
  });
});
