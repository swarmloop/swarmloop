import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { CheckCommandEntity, DocumentEntity, RunEntity } from '../../history/entities';
import { workKeyId, type WorkKey } from '../../history/stats/kept-needs';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RunningWork } from '../../sandbox/containers/running-work';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { WorkRoom } from '../../sandbox/limits/work-room';
import { copiedRepo, sharedRepo } from './repo.spec-helpers';
import type { BrowserRunner } from '../checks/browser/check-run';
import type { WaitsFor } from '../checks/pipeline-named';
import type { servicesFakes } from '../checks/check-pool.spec-helpers';
import type { EnvironmentRecord } from './types';
import { ENVIRONMENT, ProjectEnvironments } from './environments';

/** A matcher under which no command waits: no failed pipeline named one. */
export const nothingWaits: WaitsFor = () => false;

export const manifest = {
  version: 1,
  image: 'node:22-bookworm-slim',
  setup: 'npm ci',
  checks: ['npm test'],
  cache: ['/home/sandbox/.npm'],
};

/**
 * Kept needs that answer from `needs` by key id and record each key a load reads for the first time, as the repository
 * reads the keys it does not hold. A key not named answers 1 GB and 1 CPU.
 */
export function keptNeedsFake(needs: Record<string, { memoryBytes: number; cpus: number }> = {}) {
  const held = new Set<string>();
  const loaded: WorkKey[] = [];
  return {
    loaded,
    load: (keys: readonly WorkKey[]) => {
      for (const key of keys) {
        if (!held.has(workKeyId(key))) {
          held.add(workKeyId(key));
          loaded.push(key);
        }
      }
      return Promise.resolve();
    },
    need: (key: WorkKey) => needs[workKeyId(key)] ?? { memoryBytes: 1024 ** 3, cpus: 1 },
  };
}

export function setup(
  options: {
    writes?: boolean;
    probe?: string | Error;
    setupCode?: number;
    checkCode?: number;
    /** The exit code of one check command, by its text. */
    checkExit?: (command: string) => number;
    /** Check containers stay alive until every command that holds a place has its container, so the overlap never depends on disk speed. */
    holdChecks?: boolean;
    /** The lines a check writes. */
    checkLines?: number;
    config?: unknown;
    onCheck?: (repo: string) => void;
    imageId?: () => string;
    /** The image id of an image, by its name. Others answer as before. */
    imageIds?: Record<string, string>;
    /** The origin stored with the repository's checkout. None by default. */
    origin?: string;
    /** Extra files of the repository. */
    files?: Record<string, string>;
    /** No image is local until a pull or a build names it; a build of `failingBuild` fails. */
    fresh?: boolean;
    failingBuild?: Error;
    /** The runtime of the server's agent lists. An agent's own runtime never comes from it. */
    RUNTIME?: 'claude' | 'codex';
    /** The cores and memory Docker answers with. Unknown by default. */
    machine?: { cpus: number; memoryBytes: number };
    /** Runs the browser checks, as the renderer and the check network do in the server. */
    browser?: BrowserRunner;
    /** The network and the services the checks start beside a command, as fakes. */
    beside?: Pick<ReturnType<typeof servicesFakes>, 'services' | 'networks'>;
    /** The kept needs the setups ask for. None by default. */
    keptNeeds?: ConstructorParameters<typeof ProjectEnvironments>[0]['keptNeeds'];
    /** The halt signal of each run, as the server binds it. None by default: nothing is halted. */
    signal?: (key: string) => AbortSignal;
    /** The docker calls, when a test makes one hang: its answer is the promise it returns. */
    dockerAnswer?: (args: string[], signal?: AbortSignal) => Promise<string> | undefined;
    /** Every container runs until its signal aborts, then ends with the signal's reason. */
    hangContainers?: boolean;
    /** Told each time a container starts under `hangContainers`. */
    onHang?: () => void;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-env-root-'));
  const repo = (options.writes ? copiedRepo : sharedRepo)({
    '.swarmloop.json': JSON.stringify(options.config ?? manifest),
    ...options.files,
  });
  const pulled = new Set<string>();
  const clock = new FakeClock();
  const stored: { kind: string; body: string; createdAt: string }[] = [];
  const documents = {
    putDocument: jest.fn((_run: RunEntity, kind: string, body: string) => {
      stored.push({ kind, body, createdAt: clock.iso() });
      return Promise.resolve();
    }),
    latestBody: jest.fn((_key: string, kind: string) =>
      Promise.resolve([...stored].reverse().find((item) => item.kind === kind)?.body ?? null),
    ),
    documentsOfKinds: jest.fn((_runId: number, kinds: string[], prefixes: string[] = []) =>
      Promise.resolve(
        stored
          .filter((item) => kinds.includes(item.kind) || prefixes.some((prefix) => item.kind.startsWith(prefix)))
          .map((item) => item as DocumentEntity),
      ),
    ),
  };
  const spawned: SandboxLaunch[] = [];
  const alive = { now: 0, max: 0 };
  const run = jest.fn((args: string[], _timeoutMs?: number, signal?: AbortSignal) => {
    const answer = options.dockerAnswer?.(args, signal);
    if (answer) {
      return answer;
    }
    const [first, second] = args;
    if (first === 'pull') {
      pulled.add(args[1] ?? '');
    }
    if (first === 'buildx') {
      if (options.failingBuild) {
        return Promise.reject(options.failingBuild);
      }
      pulled.add(args[args.indexOf('-t') + 1] ?? '');
    }
    if (first === 'image' && second === 'inspect' && args.length === 3 && options.fresh && !pulled.has(args[2] ?? '')) {
      return Promise.reject(new Error('no such image'));
    }
    if (first === 'image' && second === 'inspect' && args.includes('{{.Id}}')) {
      return Promise.resolve(
        options.imageIds?.[args.at(-1) ?? ''] ??
          (args.at(-1) === manifest.image ? options.imageId?.() : undefined) ??
          'sha256:0123456789abcdef0123456789abcdef\n',
      );
    }
    if (first === 'image' && second === 'inspect' && args.includes('{{json .Config.Env}}')) {
      return Promise.resolve('["PATH=/usr/local/bin:/usr/bin:/bin"]');
    }
    if (first === 'run' && args.includes('-c') && (args.at(-1) ?? '').includes('certs=')) {
      return options.probe instanceof Error
        ? Promise.reject(options.probe)
        : Promise.resolve(options.probe ?? 'certs=no\nv1\n');
    }
    if (first === 'run' && (args.at(-1) ?? '').startsWith('test -f')) {
      return Promise.resolve('yes\n');
    }
    return Promise.resolve('');
  });
  const rows: CheckCommandEntity[] = [];
  const commands = {
    add: jest.fn((draft: Partial<CheckCommandEntity>) => {
      const row = {
        id: rows.length + 1,
        status: 'waiting',
        skipped: 0,
        startedAt: null,
        endedAt: null,
        exitCode: null,
        ...draft,
      } as CheckCommandEntity;
      rows.push(row);
      return Promise.resolve(row);
    }),
    save: jest.fn((row: CheckCommandEntity) => Promise.resolve(row)),
  };
  const sandbox = {
    run,
    machine: jest.fn(() => Promise.resolve(options.machine)),
    knownMachine: jest.fn(() => options.machine),
    /** The room of a machine that is unknown: it admits every start. */
    room: new WorkRoom(new RunningWork()),
    stats: jest.fn().mockResolvedValue({ cpuPercent: 5, rssBytes: 1024 }),
    withDaemonPaths: jest.fn((mounts: SandboxMount[]) => Promise.resolve(mounts)),
    kill: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
    spawn: jest.fn((launch: SandboxLaunch, _hold?: unknown, signal?: AbortSignal) => {
      spawned.push(launch);
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        containerName: 'swarmloop-r1-implement',
      });
      if (options.hangContainers) {
        // A container that runs until its halt kills it, as docker's child does: it ends with the signal's reason.
        options.onHang?.();
        signal?.addEventListener(
          'abort',
          () =>
            setImmediate(() => {
              child.emit('error', signal.reason);
              child.emit('close', null);
            }),
          { once: true },
        );
        return Promise.resolve(child);
      }
      const isCheck = launch.allowHosts.length === 0;
      if (isCheck) {
        alive.now += 1;
        alive.max = Math.max(alive.max, alive.now);
      }
      setImmediate(() => {
        if (isCheck) {
          options.onCheck?.(repo);
        }
        child.stdout.write('added 12 packages\n');
        child.stderr.write('npm warn old\n');
        if (isCheck && options.checkLines) {
          child.stdout.write(`${Array.from({ length: options.checkLines }, (_, line) => `line ${line}`).join('\n')}\n`);
        }
        const code = isCheck
          ? (options.checkExit?.(launch.project?.shell ?? '') ?? options.checkCode ?? 0)
          : (options.setupCode ?? 0);
        // A command marks itself running when it takes a place, before its disk work. A held container stays alive
        // until every running command has its own container, so containers overlap as far as the places allow.
        const close = (): void => {
          const started = new Set(spawned.map((item) => item.project?.shell));
          if (
            isCheck &&
            options.holdChecks &&
            rows.some((row) => row.status === 'running' && !started.has(row.command))
          ) {
            setImmediate(close);
            return;
          }
          if (isCheck) {
            alive.now -= 1;
          }
          child.emit('close', code);
        };
        close();
      });
      return Promise.resolve(child);
    }),
  };
  const live = { log: jest.fn(), changed: jest.fn() };
  const listed = `${options.RUNTIME ?? 'codex'}:m`;
  const env = testEnv({
    AGENTS_PLAN: listed,
    AGENTS_IMPLEMENT: listed,
    AGENTS_REVIEW: listed,
    SWARMLOOP_ROOT: root,
  });
  const service = new ProjectEnvironments({
    config: new AppConfig(env),
    env: () => env,
    clock,
    sandbox: sandbox as unknown as ConstructorParameters<typeof ProjectEnvironments>[0]['sandbox'],
    documents,
    commands,
    checkouts: { originOf: async () => options.origin ?? null },
    live,
    browser: options.browser,
    services: options.beside?.services,
    networks: options.beside?.networks,
    keptNeeds: options.keptNeeds,
    signal: options.signal,
  });
  const input = {
    run: {} as RunEntity,
    key: 'r1',
    step: 'implement',
    mounts: [{ hostPath: repo, containerPath: '/work' }],
    runtime: 'codex' as const,
  };
  const records = () =>
    stored.filter((item) => item.kind === ENVIRONMENT).map((item) => JSON.parse(item.body) as EnvironmentRecord);
  return { service, sandbox, input, spawned, records, run, stored, live, rows, alive, root, env, clock };
}
