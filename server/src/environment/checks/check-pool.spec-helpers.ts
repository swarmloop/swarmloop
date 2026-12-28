import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import type { SampleDraft } from '../../history/visits/visit';
import type { ContainerGate } from '../../sandbox/containers/container-gate';
import type { RunningWork } from '../../sandbox/containers/running-work';
import { heldSpawn } from '../../sandbox/containers/container-gate.spec-helpers';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { CheckPool } from './check-pool';
import type { CheckNetwork } from '../../sandbox/containers/check-network';
import type { CheckedRepo, EnvironmentInput } from '../project/types';
import type { CheckEntry, ServicesConfig } from '../image/manifest-types';
import type { ServicesInput } from '../services/check-input';
import type { ServicesScope } from '../services/with-services';
import type { BrowserRunner } from './browser/check-run';
import type { LiveHub } from '../../live/live.hub';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { SandboxService } from '../../sandbox/sandbox.service';

const GB = 1024 ** 3;

export const SERVICES_SCOPE: ServicesScope = {
  addresses: ['10.0.0.5'],
  launch: {
    hosts: ['db', '10.0.0.1'],
    env: [{ name: 'SWARMLOOP_SERVICES_URL', value: 'http://10.0.0.1:9223' }],
    volumes: [],
  },
};

type PoolDeps = ConstructorParameters<typeof CheckPool>[0];

/** What a check container's spawn was held with: the kind of its work and the start it joined. */
interface RecordedHold {
  work?: string;
  start?: string;
}

/**
 * The network and the services of a check, as fakes that record what they were asked for and the order of their
 * start and end; the services fail with `failure` when it is set, each start with its own error when it is a function of
 * the start's input.
 */
export function servicesFakes(failure?: Error | ((input: ServicesInput & { network: CheckNetwork }) => Error)) {
  const events: string[] = [];
  const started: (ServicesInput & { network: CheckNetwork })[] = [];
  const services: NonNullable<PoolDeps['services']> = {
    withServices: async <T>(input: (typeof started)[number], use: (scope: ServicesScope | undefined) => Promise<T>) => {
      started.push(input);
      events.push('services up');
      if (failure) {
        throw failure instanceof Error ? failure : failure(input);
      }
      try {
        return await use(SERVICES_SCOPE);
      } finally {
        events.push('services down');
      }
    },
  };
  const networks: NonNullable<PoolDeps['networks']> = {
    withNetwork: async <T>(_key: string, _runtime: string, use: (network: CheckNetwork) => Promise<T>) => {
      events.push('network up');
      try {
        return await use({ name: 'swarmloop-check-r1-1' } as CheckNetwork);
      } finally {
        events.push('network down');
      }
    },
  };
  return { services, networks, events, started };
}

/**
 * The real sandbox hold code on a docker fake: 8 CPUs, and a renderer at its address on the render network that starts on
 * all of them, and `memoryGb` of memory, of which the room is all but 1 GB. `written` lists every cpuset the renderer was given, `current()` is the one it runs on, and `changed()`
 * resolves at the next write. `docker stats` lists the renderer at 150% CPU, and `statsAnswered` resolves at its first answer.
 */
export async function rendererSandbox(memoryGb = 3) {
  const sandbox = new SandboxService(new AppConfig(testEnv({ RESERVE_MEMORY_GB: 1 })));
  const written: string[] = [];
  const waiting: (() => void)[] = [];
  let statsAnswered: () => void = () => undefined;
  sandbox.useDocker(async (args) => {
    if (args[0] === 'info') return `8 ${memoryGb * GB}`;
    if (args[0] === 'stats') {
      statsAnswered();
      return 'swarmloop-renderer-1 150.00% 300MiB / 2GiB';
    }
    if (args[0] === 'network') {
      return JSON.stringify({ rendererid: { Name: 'swarmloop-renderer-1', IPv4Address: '198.19.0.3/24' } });
    }
    written.push(args[2] ?? '');
    waiting.splice(0).forEach((resolve) => resolve());
    return '';
  });
  await sandbox.machine();
  return {
    sandbox,
    written,
    statsAnswered: new Promise<void>((resolve) => (statsAnswered = resolve)),
    current: () => written.at(-1) ?? '0-7',
    changed: () => new Promise<void>((resolve) => waiting.push(resolve)),
  };
}

export function setup(options: {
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
  holdCores?: (cores: number[]) => Promise<() => Promise<void>>;
  /** Samples the renderer while a browser check holds cores, as the environment does. */
  sampleRenderer?: (samples: SampleDraft[], commandIndex: number) => Promise<() => void>;
  /** Keeps a command running until it resolves, so a spec orders which place frees first. */
  holdClose?: (launch: SandboxLaunch) => Promise<void> | undefined;
  /** Runs a browser check, as the environment does with the renderer. */
  browser?: BrowserRunner;
  services?: PoolDeps['services'];
  networks?: PoolDeps['networks'];
  /** The room a command's place asks for memory, and the kept needs its memory is read from. */
  room?: PoolDeps['room'];
  needs?: PoolDeps['needs'];
  /** Where each check container is counted while it runs, under the start it joined, as the sandbox counts it. */
  work?: RunningWork;
}) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-pool-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const spawned: SandboxLaunch[] = [];
  const helds: (RecordedHold | undefined)[] = [];
  const names: string[] = [];
  const attempts = new Map<string, number>();
  const alive = { now: 0, max: 0 };
  const sandbox = {
    stats: jest.fn().mockResolvedValue({ cpuPercent: 5, rssBytes: 1024 }),
    kill: jest.fn().mockResolvedValue(undefined),
    spawn: jest.fn((launch: SandboxLaunch, held?: RecordedHold) => {
      spawned.push(launch);
      helds.push(held);
      const command = launch.project?.shell ?? '';
      const attempt = (attempts.get(command) ?? 0) + 1;
      attempts.set(command, attempt);
      alive.now += 1;
      alive.max = Math.max(alive.max, alive.now);
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        containerName: `swarmloop-pool-${spawned.length}`,
        memoryCapBytes: options.cap ?? 4 * GB,
      });
      names.push(child.containerName);
      if (held?.start) {
        options.work?.start(child.containerName, 'check', { start: held.start });
        child.once('close', () => options.work?.end(child.containerName));
      }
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
    config,
    checksParallel: () => limit.value,
    readCores: options.readCores,
    holdCores: options.holdCores,
    sampleRenderer: options.sampleRenderer,
    halted: options.stopped,
    clock,
    documents,
    commands,
    live,
    browser: options.browser,
    services: options.services,
    networks: options.networks,
    room: options.room,
    needs: options.needs,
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
      samples: [],
      runtime: 'codex' as const,
    }) as EnvironmentInput;
  const input = inputOf('r1');
  const repoOf = (names: string[], checks: CheckEntry[] = names, services?: ServicesConfig): CheckedRepo => {
    const rows = names.map((name, index) => ({ commandIndex: index, command: name, name }) as CheckCommandEntity);
    return {
      mount: { hostPath: join(root, 'repo'), containerPath: '/work' },
      prepared: {
        launch: { image: 'img' },
        record: { repo: 'repo', config: { checks } },
        ...(services ? { services: { config: services, commit: 'c'.repeat(40) } } : {}),
      },
      fingerprint: 'f',
      rows,
      results: [],
    } as unknown as CheckedRepo;
  };
  const checkDocuments = () => stored.filter((item) => item.kind === 'checks').map((item) => JSON.parse(item.body));
  return { pool, input, inputOf, repoOf, spawned, helds, names, checkDocuments, alive, logs, root, config };
}
