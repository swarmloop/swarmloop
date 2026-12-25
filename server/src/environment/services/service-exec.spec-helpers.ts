import { EventEmitter, once } from 'events';
import { PassThrough } from 'stream';
import type { ServiceExecDeps } from './service-exec';

/** A `docker exec` child: streams that behave as a process's do, a kill that records its signal, and a way to end it. */
export class FakeExecChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: string[] = [];
  /** What the command read from its stdin, once the writer ended it. */
  readonly input: Promise<string>;

  constructor() {
    super();
    this.input = new Promise((resolve) => {
      let text = '';
      this.stdin.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
      this.stdin.on('end', () => resolve(text));
    });
  }

  kill(signal: string = 'SIGTERM'): boolean {
    this.signals.push(signal);
    void this.finish({ code: null });
    return true;
  }

  /** Ends both streams, then closes, as a process does: all its output arrives before its close. */
  async finish(ending: { stdout?: string; stderr?: string; code: number | null }): Promise<void> {
    this.stdout.end(ending.stdout ?? '');
    this.stderr.end(ending.stderr ?? '');
    await Promise.all([once(this.stdout, 'end'), once(this.stderr, 'end')]);
    this.emit('close', ending.code);
  }
}

export interface FakeSpawn {
  spawn: ServiceExecDeps['spawn'];
  /** The args of each spawn, in order. */
  calls: string[][];
  /** The child of each spawn, in order. */
  children: FakeExecChild[];
  /** The child of the nth spawn (from 0): resolves once that spawn has happened. */
  child: (nth: number) => Promise<FakeExecChild>;
}

/** A spawn that hands out fake children, or throws `fails` when the process cannot start. */
export function fakeSpawn(fails?: Error): FakeSpawn {
  const waiting: { nth: number; resolve: (child: FakeExecChild) => void }[] = [];
  const fake: FakeSpawn = {
    calls: [],
    children: [],
    spawn: (args) => {
      fake.calls.push(args);
      if (fails) {
        throw fails;
      }
      const child = new FakeExecChild();
      fake.children.push(child);
      for (const waiter of waiting.filter((one) => one.nth === fake.children.length - 1)) {
        waiter.resolve(child);
      }
      return child as unknown as ReturnType<ServiceExecDeps['spawn']>;
    },
    child: (nth) =>
      fake.children[nth]
        ? Promise.resolve(fake.children[nth])
        : new Promise((resolve) => waiting.push({ nth, resolve })),
  };
  return fake;
}

export interface FakeDocker {
  docker: (args: string[], timeoutMs?: number) => Promise<string>;
  /** The args of each docker command, in order. */
  calls: string[][];
  /** Resolves when the first docker command has arrived. */
  called: Promise<void>;
  /** Lets the commands held by `hold` finish. */
  release: () => void;
}

/**
 * A docker runner that records its commands and fails with `fails` when it is told to. With `hold`, a command stays
 * running until `release` is called, so a spec can act while a restart is in flight.
 */
export function fakeDocker(fails?: Error, hold = false): FakeDocker {
  let release = (): void => undefined;
  let arrived = (): void => undefined;
  const gate = hold ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
  const fake: FakeDocker = {
    calls: [],
    called: new Promise<void>((resolve) => (arrived = resolve)),
    release: () => release(),
    docker: async (args) => {
      fake.calls.push(args);
      arrived();
      await gate;
      if (fails) {
        throw fails;
      }
      return '';
    },
  };
  return fake;
}
