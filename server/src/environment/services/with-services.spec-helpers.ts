import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import type { HaltedRuns } from '../../core/errors/halted-runs';
import { haltReason } from '../../core/errors/halted-runs';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { delay } from '../../core/runtime/delay';
import { resolveProjectImage } from '../image/project-image';
import type { TailKeeper } from '../../core/output/run-logs';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import { keptNeed } from '../../history/stats/kept-needs';
import type { KeptNeed, WorkKey } from '../../history/stats/kept-needs';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { CheckNetwork, CheckNetworks } from '../../sandbox/containers/check-network';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { RunningWork } from '../../sandbox/containers/running-work';
import { ServiceVolumes } from '../../sandbox/images/service-volumes';
import { WorkRoom } from '../../sandbox/limits/work-room';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { openCallHandler } from './call/handler';
import type { ComposeProject } from './compose/plan';
import { readCompose } from './compose/read';
import { pathKind, withFileTar, withFolderTar } from './repository-paths';
import { FakeExecChild } from './call/exec.spec-helpers';
import { imagesOf } from './compose/images';
import type { ServicesInput } from './check-input';
import { ProjectServices } from './with-services';

export const REPO = { path: '/work/checkouts/legacy', commit: 'a'.repeat(40) };
export const SERVED = { cpuSlice: null, cpuShares: 1024 };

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
  /** The `docker rm -f -v` of a container fails. */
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
      events.push(args.join(' '));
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
    (ms, signal) => {
      if (signal?.aborted) return Promise.reject(haltReason(signal));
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

/** The wait of the start that holds until the run's halt aborts it. */
export type HangAt =
  'read' | 'pull' | 'build' | 'fill' | 'code' | 'clock' | 'copy' | 'create' | 'start' | 'probe' | 'pause' | 'log';

/** Never answers, but rejects with the halt's reason when the signal aborts, as a call given the signal does. */
function holdUntil(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    const halt = signal;
    halt.addEventListener('abort', () => reject(haltReason(halt)), { once: true });
  });
}

/** Ends a started child the way spawnDocker does when its signal aborts: it is killed and ends with the signal's reason. */
function haltChild(child: FakeExecChild, signal: AbortSignal | undefined): void {
  signal?.addEventListener(
    'abort',
    () => {
      child.kill();
      child.emit('error', signal?.reason);
    },
    { once: true },
  );
}

/** The `use` of app: a copy of its code for the code wait, its clock file for the clock wait, else nothing. */
function appUse(hang: HangAt): { code?: string; clock?: boolean } {
  if (hang === 'code') return { code: '/var/www' };
  return hang === 'clock' ? { clock: true } : {};
}

/** The compose file the halt tests start: a db built or pulled, a port-ready app with a secret, and a worker. */
function haltProject(hang: HangAt): ComposeProject {
  const db = {
    healthcheck: { test: ['CMD-SHELL', 'pg_isready'] },
    volumes: [{ type: 'bind', source: '/work/db/init', target: '/docker-entrypoint-initdb.d' }],
  };
  return {
    services: {
      db:
        hang === 'build'
          ? { ...db, build: { context: '/work', dockerfile: 'Dockerfile' } }
          : { ...db, image: 'postgres:16' },
      app: {
        image: 'app:1',
        expose: ['8080'],
        depends_on: { db: { condition: 'service_healthy' } },
        secrets: [{ source: 'dbpass' }],
        environment: hang === 'clock' ? { LD_PRELOAD: '/usr/lib/faketime/libfaketime.so.1' } : {},
      },
      worker: { image: 'worker:1', depends_on: { app: { condition: 'service_started' } } },
    },
    secrets: { dbpass: { file: '/work/secrets/db.txt' } },
  };
}

/**
 * The start of a project's services with the real compose read, image work, volumes, copy-in, start and probes, over a
 * fake docker that records the live containers, volumes and networks. The call `hang` names holds until the halt
 * aborts it; every other call answers. The call handler, the repository's tars and the image build are the only fakes.
 */
export function haltingWorld(hang: HangAt) {
  const containers = new Set<string>();
  const volumes = new Map<string, string>();
  const networks = new Set<string>();
  let arrived = (): void => undefined;
  const hung = new Promise<void>((resolve) => (arrived = resolve));
  const halt = new AbortController();
  const project = haltProject(hang);
  const at = (kind: HangAt, signal: AbortSignal | undefined, answer: () => string): Promise<string> => {
    if (kind !== hang) return Promise.resolve(answer());
    arrived();
    return holdUntil(signal);
  };
  const stateOf = (service: string): object => {
    if (hang === 'pause' && service === 'worker') return { Status: 'created', Running: false };
    if (hang === 'log' && service === 'db') return { Status: 'exited', Running: false, ExitCode: 1 };
    return { Status: 'running', Running: true, Health: { Status: 'healthy' } };
  };
  const docker = (args: string[], _timeoutMs?: number, signal?: AbortSignal): Promise<string> => {
    if (signal?.aborted) return Promise.reject(haltReason(signal));
    const [first, second] = args;
    if (first === 'image') return Promise.reject(new Error('No such image'));
    if (first === 'pull') return at('pull', signal, () => '');
    if (first === 'create') {
      return at('create', signal, () => {
        containers.add(args[args.indexOf('--name') + 1] ?? '');
        return '';
      });
    }
    if (first === 'start') return at('start', signal, () => '');
    if (first === 'exec') return at('probe', signal, () => '');
    if (first === 'run') {
      // The named fill of a copy of code or of the clock file: a run that holds keeps its container.
      const kind: HangAt = args.some((arg) => arg.startsWith('cp -a')) ? 'code' : 'clock';
      if (kind === hang) containers.add(args[args.indexOf('--name') + 1] ?? '');
      return at(kind, signal, () => '');
    }
    if (first === 'inspect') {
      return Promise.resolve(JSON.stringify(stateOf((args.at(-1) ?? '').split('-').at(-1) ?? '')));
    }
    if (first === 'rm') {
      containers.delete(args.at(-1) ?? '');
      return Promise.resolve('');
    }
    if (first === 'volume' && second === 'create') {
      volumes.set(args.at(-1) ?? '', args[args.indexOf('--label') + 1] ?? '');
      return Promise.resolve('');
    }
    if (first === 'volume' && second === 'ls') {
      const label = (args[args.indexOf('--filter') + 1] ?? '').replace('label=', '');
      return Promise.resolve(
        [...volumes]
          .filter(([, value]) => value === label)
          .map(([name]) => name)
          .join('\n'),
      );
    }
    if (first === 'volume' && second === 'rm') {
      volumes.delete(args[2] ?? '');
    }
    return Promise.resolve('');
  };
  const spawnDocker = (args: string[], options: { signal?: AbortSignal } = {}): FakeExecChild => {
    const child = new FakeExecChild();
    const name = args[args.indexOf('--name') + 1] ?? '';
    if (args.includes('docker-compose')) {
      containers.add(name);
      if (hang === 'read') {
        arrived();
        haltChild(child, options.signal);
      } else {
        void Promise.resolve().then(() => child.finish({ stdout: JSON.stringify(project), code: 0 }));
      }
    } else if (args[0] === 'run') {
      containers.add(name);
      if (hang === 'fill') {
        arrived();
      } else {
        void child.input.then(() => {
          containers.delete(name);
          child.stdout.resume();
          return child.finish({ code: 0 });
        });
      }
    } else if (args[0] === 'cp') {
      if (hang === 'copy') {
        arrived();
      } else {
        void child.input.then(() => child.finish({ code: 0 }));
      }
    } else if (args[0] === 'logs') {
      if (hang === 'log') {
        arrived();
        haltChild(child, options.signal);
      } else {
        void Promise.resolve().then(() => child.finish({ code: 0 }));
      }
    }
    return child;
  };
  jest
    .mocked(pathKind)
    .mockImplementation((_repo, _service, path) => Promise.resolve(path.includes('secrets') ? 'file' : 'folder'));
  jest.mocked(withFolderTar).mockImplementation((_repo, _path, use) => use(Readable.from(['folder'])));
  jest.mocked(withFileTar).mockImplementation((_repo, _path, _name, use) => use(Readable.from(['file'])));
  jest
    .mocked(resolveProjectImage)
    .mockImplementation((_docker, _path, _project, _config, _ref, _keep, _options, signal) =>
      at('build', signal, () => 'built:1'),
    );
  const sandbox = {
    run: docker,
    spawnDocker,
    dockerAnswers: () => Promise.resolve(true),
    memoryCap: () => Promise.resolve(undefined),
    withDaemonPaths: (mounts: SandboxMount[]) =>
      Promise.resolve(mounts.map((mount) => ({ ...mount, daemonPath: '/daemon/app' }))),
  };
  const folder = mkdtempSync(join(tmpdir(), 'with-services-halt-'));
  const config = new AppConfig(testEnv({ AGENTS_PARALLEL: 1, SWARMLOOP_ROOT: folder }));
  const clock = new FakeClock();
  const keptNeeds = {
    load: () => Promise.resolve(),
    need: (key: WorkKey, writes: boolean) => keptNeed([], undefined, key, writes),
  } as unknown as KeptNeedsRepository;
  const networkAt = (name: string): CheckNetwork =>
    ({
      name,
      addressOf: (container: string) => Promise.resolve(`10.9.0.${container.length}`),
      egressAddress: () => Promise.resolve('10.9.0.2'),
      egress: {
        openServiceDoor: () => Promise.resolve({ release: () => undefined }),
      },
    }) as unknown as CheckNetwork;
  const checkNetworks = {
    withNetwork: <T>(key: string, _runtime: string, use: (network: CheckNetwork) => Promise<T>, prefix = '') => {
      const name = `${prefix}${key}-1`;
      networks.add(name);
      return use(networkAt(name)).finally(() => networks.delete(name));
    },
  } as unknown as CheckNetworks;
  const haltedRuns = {
    signal: () => halt.signal,
    halted: () => halt.signal.aborted,
    haltOf: () => null,
    onHalted: () => undefined,
  } as unknown as HaltedRuns;
  const services = new ProjectServices(
    sandbox as unknown as SandboxService,
    checkNetworks,
    new ContainerGate(config),
    { pathOf: () => Promise.resolve(null) } as unknown as CheckoutRepository,
    { latestBody: () => Promise.resolve('legacy\n') } as unknown as DocumentRepository,
    config,
    clock,
    keptNeeds,
    (ms, signal) => {
      if (hang === 'pause') arrived();
      return delay(ms, signal);
    },
    haltedRuns,
  );
  const start = () =>
    services.withAgentServices(
      {
        key: 'PROJ-1',
        step: 'implement',
        attemptId: 'attempt-1',
        services: { compose: 'docker-compose.yml', use: { db: {}, app: appUse(hang), worker: {} } },
        repo: REPO,
        served: SERVED,
        runtime: 'claude',
        onPaused: () => undefined,
        onWait: () => undefined,
      },
      () => Promise.resolve(),
    );
  return { start, hung, halt, containers, volumes, networks };
}
