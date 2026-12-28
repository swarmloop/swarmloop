import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { RunEntity } from '../../history/entities';
import type { CheckNetwork } from '../../sandbox/containers/check-network';
import type { Egress } from '../../sandbox/containers/egress';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import type { ScreensConfig } from '../image/manifest-types';
import type { ServeDeps } from './serve-container';

export const NAME = 'swarmloop-r1-checks-screens';

export const screens: ScreensConfig = {
  serve: 'npm run serve',
  url: 'http://localhost:3921',
  pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
};

export const BUILD = 'npm run build';

/** A build container that never exits; its spawn's signal ends it with the signal's reason, after the spawn returns. */
function hangingBuild(signal: AbortSignal | undefined) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    containerName: 'swarmloop-r1-checks-0',
  });
  signal?.addEventListener('abort', () => setImmediate(() => child.emit('error', signal.reason)), { once: true });
  return child;
}

/** A build container that prints its output, lets the clock pass and exits. */
function buildChild(build: NonNullable<ServingOptions['build']>, clock: FakeClock, stop: () => void) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    containerName: 'swarmloop-r1-checks-0',
    memoryCapBytes: build.memoryCapBytes,
  });
  setImmediate(() => {
    child.stdout.write(`${build.output}\n`);
    setImmediate(() => {
      clock.advance(build.takesMs ?? 0);
      if (build.stopped) {
        stop();
      }
      child.emit('close', build.code);
    });
  });
  return child;
}

export interface ServingOptions {
  /** How many asks of the app fail before it answers. Never answers when Infinity. */
  failures?: number;
  /** The serve command prints this and exits with the code. */
  exits?: { output: string; code: number };
  /**
   * The project names this build: it prints its output, takes this long on the clock and exits with the code. It runs
   * under a memory cap when `memoryCapBytes` is set, and a person stops the run while it runs when `stopped` is set.
   */
  build?: {
    output: string;
    code: number;
    takesMs?: number;
    memoryCapBytes?: number;
    stopped?: boolean;
    /** The build never exits on its own: an abort of the spawn's signal ends it with the signal's reason, as docker's kill does. */
    hangs?: boolean;
  };
  /** The spawn rejects with this, or the child emits it as an 'error' event. */
  spawnFails?: Error;
  childError?: Error;
  /** Docker does not answer: assertReady rejects with this. */
  dockerDown?: Error;
  /** The `docker kill` rejects with this. */
  killFails?: Error;
}

export function setupServing(options: ServingOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-serve-'));
  const clock = new FakeClock();
  const launches: SandboxLaunch[] = [];
  const calls: string[][] = [];
  const events: string[] = [];
  let asks = 0;
  let stoppedRun = false;
  const halted = (key: string) => key === 'r1' && stoppedRun;
  let exitSeen = () => undefined as void;
  const exit = new Promise<void>((resolve) => {
    exitSeen = resolve;
  });
  let startBuild = () => undefined as void;
  const buildStarted = new Promise<void>((resolve) => {
    startBuild = resolve;
  });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    containerName: NAME,
  });
  const sandbox = {
    stats: jest.fn().mockResolvedValue({ cpuPercent: 1, rssBytes: 1024 }),
    spawn: jest.fn((launch: SandboxLaunch, _hold?: unknown, signal?: AbortSignal) => {
      launches.push(launch);
      if (options.build && launch.project?.shell === BUILD) {
        startBuild();
        if (options.build.hangs) {
          return Promise.resolve(hangingBuild(signal));
        }
        return Promise.resolve(
          buildChild(options.build, clock, () => {
            stoppedRun = true;
          }),
        );
      }
      if (options.spawnFails) {
        return Promise.reject(options.spawnFails);
      }
      if (options.childError) {
        const failure = options.childError;
        setImmediate(() => child.emit('error', failure));
      }
      if (options.exits) {
        const { output, code } = options.exits;
        setImmediate(() => {
          child.stdout.write(`${output}\n`);
          setImmediate(() => {
            child.emit('close', code);
            exitSeen();
          });
        });
      }
      return Promise.resolve(child);
    }),
    kill: jest.fn(() => {
      events.push('kill');
      setImmediate(() => {
        events.push('closed');
        child.emit('close', 137);
      });
      return options.killFails ? Promise.reject(options.killFails) : Promise.resolve();
    }),
    remove: jest.fn(() => Promise.resolve()),
    assertReady: jest.fn(() => (options.dockerDown ? Promise.reject(options.dockerDown) : Promise.resolve())),
    run: jest.fn((args: string[]) => {
      calls.push(args);
      if (args[0] !== 'exec') {
        return Promise.resolve('');
      }
      if (args.includes('sh') && args.at(-2) === 'sh') {
        asks += 1;
        // An app whose serve command exits is asked until the exit has been seen.
        if (options.exits) {
          return exit.then(() => Promise.reject(new Error('Command failed\ncurl: (7) Failed to connect')));
        }
        return asks > (options.failures ?? 0)
          ? Promise.resolve('')
          : Promise.reject(new Error('Command failed\ncurl: (7) Failed to connect'));
      }
      return args.at(-1) === 'bad'
        ? Promise.reject(Object.assign(new Error('boom'), { cause: { code: 4 } }))
        : Promise.resolve('line one\nline two\n');
    }),
  };
  const mount = { hostPath: '/tmp/worktrees/r1/demo', containerPath: '/work/demo' };
  const network: CheckNetwork = {
    name: 'swarmloop-check-r1-1',
    egress: {} as Egress,
    addressOf: (container) => Promise.resolve(container === 'swarmloop-check-r1-1-web' ? '10.9.0.8' : '10.9.0.7'),
    egressAddress: () => Promise.resolve('10.9.0.3'),
  };
  const deps: ServeDeps = {
    root,
    clock,
    sandbox: sandbox as unknown as ServeDeps['sandbox'],
    input: {
      run: {} as RunEntity,
      key: 'r1',
      step: 'checks',
      mounts: [mount],
      runtime: 'codex',
    },
    launch: {
      image: 'node:22',
      cliVolume: 'swarmloop-cli-codex-0123456789ab',
      path: '/usr/bin',
      certFile: false,
      caches: [],
    },
    mount,
    screens: options.build ? { ...screens, build: BUILD } : screens,
    round: '1',
    halted,
    pause: (ms) => {
      clock.advance(ms);
      return new Promise((resolve) => setImmediate(resolve));
    },
  };
  return { deps, network, sandbox, launches, calls, events, root, clock, mount, halted, buildStarted };
}
