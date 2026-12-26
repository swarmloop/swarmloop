import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { TailKeeper } from '../../core/output/run-logs';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import { keptNeed } from '../../history/stats/kept-needs';
import type { KeptNeed, WorkKey } from '../../history/stats/kept-needs';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { CheckNetwork, CheckNetworks } from '../../sandbox/containers/check-network';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { RunningWork } from '../../sandbox/containers/running-work';
import { FaketimeVolume } from '../../sandbox/images/faketime-volume';
import { ServiceVolumes } from '../../sandbox/images/service-volumes';
import { WorkRoom } from '../../sandbox/limits/work-room';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { openCallHandler } from './call-handler';
import type { ComposeProject } from './compose-plan';
import { readCompose } from './compose-read';
import { pathKind, withFileTar, withFolderTar } from './repository-paths';
import { FakeExecChild } from './service-exec.spec-helpers';
import { imagesOf } from './service-images';
import type { ServicesInput } from './check-input';
import { ProjectServices } from './with-services';

export const REPO = { path: '/work/checkouts/legacy', commit: 'a'.repeat(40) };
export const SERVED = { cpuSlice: null, cpuShares: 1024 };
const FAKETIME = 'swarmloop-faketime-0123456789ab';

/** db is healthy after a probe, app answers on 8080 after db, worker has no port and runs after app. */
export const PROJECT: ComposeProject = {
  services: {
    db: {
      image: 'postgres:16',
      healthcheck: { test: ['CMD-SHELL', 'pg_isready'] },
      volumes: [
        { type: 'volume', source: 'pgdata', target: '/var/lib/postgresql/data' },
        { type: 'bind', source: '/work/db/init', target: '/docker-entrypoint-initdb.d' },
      ],
    },
    app: {
      image: 'app:1',
      expose: ['8080'],
      depends_on: { db: { condition: 'service_healthy' } },
      secrets: [{ source: 'dbpass' }],
    },
    worker: { image: 'worker:1', depends_on: { app: { condition: 'service_started' } } },
  },
  secrets: { dbpass: { file: '/work/secrets/db.txt' } },
};

export const USE = { db: {}, app: { code: '/var/www', clock: true }, worker: {} };

type StateOf = (elapsedMs: number, asked: number) => object;

export interface WorldOptions {
  project?: ComposeProject;
  /** What a repository path is; a path that is not named is a folder. */
  kinds?: Record<string, 'file' | 'folder'>;
  states?: Record<string, StateOf>;
  logs?: Record<string, string>;
  /** `docker create` of this container fails with this. */
  createFails?: { container: string; error: Error };
  dockerDown?: boolean;
  /** removeVolumes answers with these volumes, which it could not remove. */
  leftVolumes?: string[];
  /** `docker cp` of a file ends with exit code 1 and this error output. */
  copyFails?: string;
  /** `docker cp` of a file never ends, until it is killed. */
  copyHangs?: boolean;
  /** The `docker rm -f` of a container fails. */
  removeFails?: boolean;
  /** AGENTS_PARALLEL: one by default. */
  parallel?: number;
  /** The room the gate asks: Docker's memory less the reserve, and its CPUs. Without it the gate has no room. */
  room?: { totalBytes: number; cpus: number };
  /** The kept need of a key; a key it does not answer takes its starting value. */
  needs?: (key: WorkKey) => KeptNeed | undefined;
  /** The memory cap that the sandbox gives every container. */
  memoryCap?: number;
  /** The `repos` document of the run. */
  repos?: string;
  /** This volume call fails with this error. */
  volumeFails?: { call: 'fillFromTar' | 'createNamed' | 'createCopy' | 'createClock'; error: Error };
  /** The faketime volume cannot be made. */
  faketimeFails?: Error;
  /** The call handler cannot bind. */
  handlerFails?: Error;
}

/**
 * ProjectServices with every outside part faked: docker, the compose read, the repository at the commit, the volumes,
 * the call handler and the egress door. Everything that happens goes into `events`, in order.
 */
export function world(options: WorldOptions = {}) {
  const clock = new FakeClock();
  const begun = clock.now();
  const events: string[] = [];
  const created: string[][] = [];
  const asked: Record<string, number> = {};
  const network = (name: string): CheckNetwork =>
    ({
      name,
      egress: {
        openServiceDoor: ({ door, target }: { door: string; target: string }) => {
          events.push(`door ${door} to ${target}`);
          return Promise.resolve({ release: () => events.push('door released') });
        },
      },
      addressOf: (container: string) => Promise.resolve(`10.9.0.${container.length}`),
      egressAddress: () => Promise.resolve('10.9.0.2'),
    }) as unknown as CheckNetwork;
  const work = new RunningWork();
  const statsAsked: string[] = [];
  const run = (args: string[]): Promise<string> => {
    const container = args.at(-1) ?? '';
    if (args[0] === 'create') {
      const name = args[args.indexOf('--name') + 1] ?? '';
      if (options.createFails?.container === name) {
        return Promise.reject(options.createFails.error);
      }
      created.push(args);
      events.push(`create ${name}`);
    } else if (args[0] === 'start') {
      events.push(`start ${container}`);
    } else if (args[0] === 'inspect') {
      const service = container.replace(/^.*-(db|app|worker)$/, '$1');
      asked[service] = (asked[service] ?? 0) + 1;
      const state = options.states?.[service]?.(clock.now() - begun, asked[service]);
      return Promise.resolve(
        JSON.stringify(state ?? { Status: 'running', Running: true, Health: { Status: 'healthy' } }),
      );
    } else if (args[0] === 'exec') {
      events.push(`probe ${args.at(-2)} ${args.at(-1)}`);
    } else if (args[0] === 'rm') {
      events.push(`rm ${container}`);
      return options.removeFails ? Promise.reject(new Error('busy')) : Promise.resolve('');
    }
    return Promise.resolve('');
  };
  const spawnDocker = (args: string[]) => {
    const child = new FakeExecChild();
    if (args[0] === 'cp') {
      void child.input.then((text) => {
        events.push(`cp ${args[2]} ${text}`);
        if (options.copyHangs) {
          const kill = child.kill.bind(child);
          child.kill = (signal) => {
            events.push('cp killed');
            return kill(signal);
          };
          return undefined;
        }
        return child.finish(options.copyFails ? { stderr: options.copyFails, code: 1 } : { code: 0 });
      });
    } else {
      void Promise.resolve().then(() => child.finish({ stdout: options.logs?.[args[1] ?? ''] ?? '', code: 0 }));
    }
    return child;
  };
  const sandbox = {
    run,
    spawnDocker,
    dockerAnswers: () => Promise.resolve(options.dockerDown !== true),
    memoryCap: () => Promise.resolve(options.memoryCap),
    work,
    stats: jest.fn((name: string) => {
      statsAsked.push(name);
      return Promise.resolve({ cpuPercent: 10, rssBytes: 1024 });
    }),
  };
  const failing = (call: NonNullable<WorldOptions['volumeFails']>['call']): Promise<void> =>
    options.volumeFails?.call === call ? Promise.reject(options.volumeFails.error) : Promise.resolve();
  const volumes = {
    fillFromTar: async (_network: string, volume: string, tar: Readable) => {
      await failing('fillFromTar');
      let text = '';
      for await (const chunk of tar) {
        text += String(chunk);
      }
      events.push(`fill ${volume} ${text}`);
    },
    createNamed: async (_network: string, volume: string) => {
      await failing('createNamed');
      events.push(`named ${volume}`);
    },
    createCopy: async (_network: string, volume: string, image: string, path: string) => {
      await failing('createCopy');
      events.push(`copy ${volume} of ${image}:${path}`);
    },
    createClock: async (_network: string, now: string) => {
      await failing('createClock');
      events.push(`clock ${now}`);
    },
    removeVolumes: () => {
      events.push('volumes removed');
      return Promise.resolve(options.leftVolumes ?? []);
    },
  };
  const volumeDeps: { keep: TailKeeper }[] = [];
  jest.mocked(ServiceVolumes).mockImplementation((deps) => {
    volumeDeps.push(deps);
    return volumes as unknown as ServiceVolumes;
  });
  jest.mocked(FaketimeVolume).mockImplementation(
    () =>
      ({
        ensure: () => {
          if (options.faketimeFails) {
            return Promise.reject(options.faketimeFails);
          }
          events.push('faketime ensured');
          return Promise.resolve(FAKETIME);
        },
      }) as unknown as FaketimeVolume,
  );
  const composeRequests: unknown[] = [];
  const composeDeps: { keep: TailKeeper }[] = [];
  jest.mocked(readCompose).mockImplementation((deps, request) => {
    composeDeps.push(deps);
    composeRequests.push(request);
    events.push('compose read');
    return Promise.resolve(options.project ?? PROJECT);
  });
  const imageDeps: { repositories: () => Promise<string[]> }[] = [];
  jest.mocked(imagesOf).mockImplementation((deps, plans) => {
    imageDeps.push(deps);
    plans.forEach((plan) => events.push(`image ${plan.name}`));
    return Promise.resolve(new Map(plans.map((plan) => [plan.name, `${plan.name}:image`])));
  });
  jest
    .mocked(pathKind)
    .mockImplementation((_repo, _service, path) => Promise.resolve(options.kinds?.[path] ?? 'folder'));
  jest.mocked(withFolderTar).mockImplementation((_repo, path, use) => use(Readable.from([`folder ${path}`])));
  jest
    .mocked(withFileTar)
    .mockImplementation((_repo, path, baseName, use) => use(Readable.from([`file ${path} as ${baseName}`])));
  jest.mocked(openCallHandler).mockImplementation((handler) => {
    if (options.handlerFails) {
      return Promise.reject(options.handlerFails);
    }
    events.push(
      `handler for ${[...handler.services.keys()].join(' ')} bound to ${handler.bind} for ${handler.allowFrom}`,
    );
    return Promise.resolve({
      target: '198.19.0.4:41000',
      close: () => Promise.resolve(void events.push('handler closed')),
    });
  });
  const networks = {
    withNetwork: <T>(
      key: string,
      _runtime: string,
      use: (network: CheckNetwork) => Promise<T>,
      prefix = 'swarmloop-check-',
    ) => use(network(`${prefix}${key}-1`)),
  } as unknown as CheckNetworks;
  const folder = mkdtempSync(join(tmpdir(), 'with-services-'));
  const config = new AppConfig(testEnv({ AGENTS_PARALLEL: options.parallel ?? 1, SWARMLOOP_ROOT: folder }));
  const room = options.room ? new WorkRoom(work) : undefined;
  room?.useSize(() => options.room);
  const gate = new ContainerGate(config, room);
  const loads: WorkKey[][] = [];
  const keptNeeds = {
    load: (keys: readonly WorkKey[]) => {
      loads.push([...keys]);
      return Promise.resolve();
    },
    need: (key: WorkKey, writes: boolean) => options.needs?.(key) ?? keptNeed([], undefined, key, writes),
  } as unknown as KeptNeedsRepository;
  const services = new ProjectServices(
    sandbox as unknown as SandboxService,
    networks,
    gate,
    { pathOf: () => Promise.resolve(null) } as unknown as CheckoutRepository,
    { latestBody: () => Promise.resolve(options.repos ?? 'legacy\n') } as unknown as DocumentRepository,
    config,
    clock,
    keptNeeds,
    (ms) => {
      clock.advance(ms);
      return Promise.resolve();
    },
  );
  const input = (extra: Partial<ServicesInput> = {}): ServicesInput => ({
    key: 'PROJ-1',
    step: 'implement',
    attemptId: 'attempt-1',
    services: { compose: 'docker-compose.yml', use: USE },
    repo: REPO,
    served: SERVED,
    ...extra,
  });
  return {
    services,
    events,
    created,
    gate,
    input,
    network: network('swarmloop-check-PROJ-1-1'),
    elapsed: () => clock.now() - begun,
    composeRequests,
    composeDeps,
    volumeDeps,
    imageDeps,
    folder,
    work,
    room,
    loads,
    statsAsked,
  };
}
