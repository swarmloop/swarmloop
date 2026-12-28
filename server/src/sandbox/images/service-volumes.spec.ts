import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { STEADY_NOW } from '../render/steady-page';
import { ServiceVolumes } from './service-volumes';
import type { TarChild } from './tar-feed';

const TOOLS = 'tools-image';

interface FakeState {
  volumes: Map<string, string>;
  failRemove: string[];
  failCreate: string[];
}

function fakeDocker(state: FakeState) {
  const calls: string[][] = [];
  const docker = (args: string[]) => {
    calls.push(args);
    const [first, second] = args;
    if (first === 'volume' && second === 'create') {
      const volume = args.at(-1) ?? '';
      if (state.failCreate.includes(volume)) {
        return Promise.reject(new Error('no space left'));
      }
      state.volumes.set(volume, args[args.indexOf('--label') + 1] ?? '');
      return Promise.resolve(`${volume}\n`);
    }
    if (first === 'volume' && second === 'ls') {
      const wanted = (args[args.indexOf('--filter') + 1] ?? '').replace('label=', '');
      return Promise.resolve(
        `${[...state.volumes]
          .filter(([, label]) => label === wanted)
          .map(([name]) => name)
          .join('\n')}\n`,
      );
    }
    if (first === 'volume' && second === 'rm') {
      const volume = args[2] ?? '';
      if (state.failRemove.includes(volume)) {
        return Promise.reject(new Error('in use'));
      }
      state.volumes.delete(volume);
    }
    return Promise.resolve('');
  };
  return { docker, calls };
}

class FakeChild extends EventEmitter implements TarChild {
  readonly stdin = new PassThrough();
  readonly stderr = new PassThrough();
  readonly received: Buffer[] = [];
  killed = 0;

  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer) => this.received.push(chunk));
  }

  kill() {
    this.killed += 1;
    this.emit('close', null);
  }

  exit(code: number) {
    this.emit('close', code);
  }
}

function harness() {
  const state: FakeState = { volumes: new Map(), failRemove: [], failCreate: [] };
  const { docker, calls } = fakeDocker(state);
  const child = new FakeChild();
  const spawned: string[][] = [];
  let spawnedSignal!: () => void;
  const started = new Promise<void>((resolve) => {
    spawnedSignal = resolve;
  });
  const keep = jest.fn((_what: string, text: string) => Promise.resolve(text));
  const volumes = new ServiceVolumes({
    docker,
    toolsImage: TOOLS,
    keep,
    spawn: (args) => {
      spawned.push(args);
      spawnedSignal();
      return child;
    },
  });
  return { volumes, state, calls, child, spawned, started, keep };
}

const runs = (calls: string[][]) => calls.filter((call) => call[0] === 'run');

describe('ServiceVolumes copies and clock', () => {
  it('gives each check and step its own labelled copy of the service image, writable by all', async () => {
    const { volumes, state, calls } = harness();
    await volumes.createCopy('swarmloop-check-a-1', 'swarmloop-check-a-1-code-legacy', 'legacy-image', '/var/www');
    await volumes.createCopy(
      'swarmloop-services-r-implement-2',
      'swarmloop-services-r-implement-2-code-legacy',
      'legacy-image',
      '/var/www',
    );
    expect([...state.volumes]).toEqual([
      ['swarmloop-check-a-1-code-legacy', 'swarmloop.services=swarmloop-check-a-1'],
      ['swarmloop-services-r-implement-2-code-legacy', 'swarmloop.services=swarmloop-services-r-implement-2'],
    ]);
    const first = runs(calls)[0] ?? [];
    expect(first).toEqual(
      expect.arrayContaining(['--rm', '--network', 'none', '--user', '0:0', '--entrypoint', 'sh', 'legacy-image']),
    );
    expect(first.join(' ')).toContain('type=volume,src=swarmloop-check-a-1-code-legacy,dst=/out');
    expect(first.join(' ')).toContain('cp -a "$1"/. /out/ && chmod -R a+rwX /out');
    expect(first.slice(-2)).toEqual(['sh', '/var/www']);
  });

  it('makes an empty labelled volume', async () => {
    const { volumes, state, calls } = harness();
    await volumes.createNamed('swarmloop-check-a-1', 'swarmloop-check-a-1-code-db');
    expect(state.volumes.get('swarmloop-check-a-1-code-db')).toBe('swarmloop.services=swarmloop-check-a-1');
    expect(runs(calls)).toHaveLength(0);
  });

  it('starts the clock file at the given instant, mode 666 in a 777 folder', async () => {
    const { volumes, state, calls } = harness();
    await volumes.createClock('swarmloop-check-a-1', STEADY_NOW);
    expect(state.volumes.has('swarmloop-check-a-1-clock')).toBe(true);
    const run = runs(calls)[0] ?? [];
    expect(run).toContain(TOOLS);
    expect(run.join(' ')).toContain('chmod 666 /out/now && chmod 777 /out');
    expect(run.slice(-2)).toEqual(['sh', '@2026-01-01 12:00:00']);
  });

  it('names the volume and the words of docker when a call fails', async () => {
    const { volumes, state } = harness();
    state.failCreate.push('swarmloop-check-a-1-clock');
    const error = await volumes.createClock('swarmloop-check-a-1', STEADY_NOW).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SwarmloopError);
    expect((error as SwarmloopError).category).toBe('environment');
    expect((error as SwarmloopError).message).toContain('swarmloop-check-a-1-clock');
    expect((error as SwarmloopError).message).toContain('no space left');
  });
});

describe('ServiceVolumes.removeVolumes', () => {
  it('removes only the volumes of that network and returns the ones that stay', async () => {
    const { volumes, state } = harness();
    await volumes.createNamed('swarmloop-check-a-1', 'swarmloop-check-a-1-code-db');
    await volumes.createClock('swarmloop-check-a-1', STEADY_NOW);
    await volumes.createNamed('swarmloop-check-a-10', 'swarmloop-check-a-10-code-db');
    await volumes.createNamed('swarmloop-check-b-1', 'swarmloop-check-b-1-code-db');
    state.failRemove.push('swarmloop-check-a-1-code-db');
    expect(await volumes.removeVolumes('swarmloop-check-a-1')).toEqual(['swarmloop-check-a-1-code-db']);
    expect([...state.volumes.keys()].sort()).toEqual([
      'swarmloop-check-a-1-code-db',
      'swarmloop-check-a-10-code-db',
      'swarmloop-check-b-1-code-db',
    ]);
  });
});

describe('ServiceVolumes.fillFromTar', () => {
  afterEach(() => jest.restoreAllMocks());

  it('streams the tar into a labelled volume through the tools image and makes it writable by all', async () => {
    const { volumes, state, child, spawned, started } = harness();
    const filled = volumes.fillFromTar(
      'swarmloop-check-a-1',
      'swarmloop-check-a-1-code-web',
      Readable.from([Buffer.from('tar-bytes')]),
    );
    await started;
    const args = spawned[0] ?? [];
    expect(args.indexOf('-i')).toBeGreaterThan(-1);
    expect(args.indexOf('-i')).toBeLessThan(args.indexOf('--name'));
    expect(args).toEqual(
      expect.arrayContaining(['swarmloop.services=swarmloop-check-a-1', '--network', 'none', '--user', '0:0', TOOLS]),
    );
    expect(args.at(-1)).toBe('tar -x -C /out && chmod -R a+rwX /out');
    child.exit(0);
    await filled;
    expect(Buffer.concat(child.received).toString()).toBe('tar-bytes');
    expect(state.volumes.get('swarmloop-check-a-1-code-web')).toBe('swarmloop.services=swarmloop-check-a-1');
  });

  it('rejects with the last stderr when the fill exits with an error', async () => {
    const { volumes, child, started } = harness();
    const filled = volumes.fillFromTar(
      'swarmloop-check-a-1',
      'swarmloop-check-a-1-code-web',
      Readable.from([Buffer.from('x')]),
    );
    const failed = filled.catch((caught: unknown) => caught);
    await started;
    await new Promise<void>((resolve) => child.stderr.write('tar: short read\n', () => resolve()));
    child.exit(2);
    const error = await failed;
    expect(error).toBeInstanceOf(SwarmloopError);
    expect((error as SwarmloopError).message).toContain('swarmloop-check-a-1-code-web');
    expect((error as SwarmloopError).message).toContain('exit code 2');
    expect((error as SwarmloopError).message).toContain('tar: short read');
  });

  it('hands the error output of a fill to the keeper and says what it keeps', async () => {
    const { volumes, child, started, keep } = harness();
    keep.mockResolvedValue('… 40 earlier lines not shown; the whole output: /work/logs/fill-log.txt\ntar: short read');
    const failed = volumes
      .fillFromTar('swarmloop-check-a-1', 'swarmloop-check-a-1-code-web', Readable.from([Buffer.from('x')]))
      .catch((caught: unknown) => caught);
    await started;
    await new Promise<void>((resolve) => child.stderr.write('tar: short read\n', () => resolve()));
    child.exit(1);
    expect(((await failed) as SwarmloopError).message).toBe(
      'volume swarmloop-check-a-1-code-web: the fill ended with exit code 1:\n… 40 earlier lines not shown; the whole output: /work/logs/fill-log.txt\ntar: short read',
    );
    expect(keep).toHaveBeenCalledWith('volume swarmloop-check-a-1-code-web', 'tar: short read');
  });

  it('kills a fill that never ends, removes its container and rejects', async () => {
    jest.useFakeTimers();
    try {
      const { volumes, child, started, calls } = harness();
      const failed = volumes
        .fillFromTar('swarmloop-check-a-1', 'swarmloop-check-a-1-code-web', new Readable({ read() {} }))
        .catch((caught: unknown) => caught);
      await started;
      jest.advanceTimersByTime(5 * 60_000);
      expect(child.killed).toBe(1);
      expect(((await failed) as SwarmloopError).message).toContain('did not end within 5 minutes');
      expect(calls).toContainEqual(['rm', '-f', '-v', 'swarmloop-check-a-1-code-web-fill']);
    } finally {
      jest.useRealTimers();
    }
  });
});
