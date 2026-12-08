import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { CheckCommandEntity } from '../../../history/entities';
import type { CheckNetwork } from '../../../sandbox/containers/check-network';
import type { Egress } from '../../../sandbox/containers/egress';
import { RendererUnavailable } from '../../../sandbox/render/renderer-unavailable';
import type { ScreensConfig } from '../../image/manifest-types';
import type { ServeDeps, Served } from '../../screens/serve-container';
import type { CheckedRepo, CheckOutcome, EnvironmentInput } from '../../project/types';
import { runBrowserCheck, type BrowserCheckDeps } from './check-run';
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
  pages: [],
  hosts: ['fonts.example.com', 'localhost'],
};

function setup(options: { down?: string | null; renderer?: 'down' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'browser-check-'));
  const doors: { door: string; target: string; released: boolean }[] = [];
  const contexts: { request: Parameters<BrowserCheckDeps['renderer']['openCheckBrowser']>[0]; target: string }[] = [];
  const networks: string[] = [];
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
    config: new AppConfig(testEnv({ SWARMLOOP_ROOT: root })),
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
  const repo = (config: Partial<ScreensConfig> | null = screens, index = 0): CheckedRepo => {
    const mount = { hostPath: join(root, 'web'), containerPath: '/work' };
    const row = { commandIndex: index, command: 'npx e2e run', attemptId: 'att-1' } as CheckCommandEntity;
    return {
      mount,
      prepared: {
        launch: { image: 'img' },
        record: { repo: 'web', config: { checks: [], ...(config ? { screens: config } : {}) } },
        origins: [],
      },
      fingerprint: 'f',
      rows: [row],
      results: [],
    } as unknown as CheckedRepo;
  };
  const input = { key: 'r1', step: 'checks', mounts: [], runtime: 'codex', attempt: 4 } as unknown as EnvironmentInput;
  const entryOf = (index = 0) => ({
    row: { commandIndex: index, command: 'npx e2e run', attemptId: 'att-1' } as CheckCommandEntity,
  });
  const put = (name: string): void => {
    mkdirSync(join(root, 'web', 'test-results'), { recursive: true });
    writeFileSync(join(root, 'web', 'test-results', name), 'x');
  };
  return { deps, repo, input, entryOf, doors, contexts, networks, put };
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

  it('leases the app and the allowed screens hosts to the browser', async () => {
    const { deps, repo, input, entryOf, contexts } = setup();
    await runBrowserCheck(deps, input, repo(), entryOf(), async () => passed);
    const hosts = contexts[0].request.hosts;
    expect(hosts[0]).toBe('10.1.1.2');
    expect(hosts).toContain('fonts.example.com');
    expect(hosts).not.toContain('localhost');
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

  it('keeps the files of the check and names them on a failure', async () => {
    const { deps, repo, input, entryOf, put } = setup();
    const result = await runBrowserCheck(deps, input, repo(), entryOf(2), async () => {
      put('home.png');
      return { exitCode: 1, tail: 'red' };
    });
    expect(result.files).toContain('/work/brief/images/check-files/4/web/2/home.png');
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
