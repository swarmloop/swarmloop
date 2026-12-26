import type { DockerRunner } from '../containers/run-containers';
import { RENDER_NETWORK } from '../containers/egress';
import { gate } from '../../core/runtime/background-work.spec-helpers';
import { RendererCores } from './renderer-cores';

const listing = JSON.stringify({
  proxyid: { Name: 'proxy', IPv4Address: '198.19.0.2/24' },
  rendererid: { Name: 'swarmloop-renderer-1', IPv4Address: '198.19.0.3/24' },
});

/** A docker fake that lists `listing` for the render network, answers `info`, and records every other call. It fails every call while `state.down` is set. */
function fakeDocker(options: { listing?: string; failUpdate?: boolean } = {}) {
  const updates: string[][] = [];
  const state = { down: false };
  const docker: DockerRunner = async (args) => {
    if (state.down) throw new Error('docker is down');
    if (args[0] === 'info') return '';
    if (args[0] === 'network') {
      if (!args.includes(RENDER_NETWORK) || options.listing === undefined) throw new Error('no such network');
      return options.listing;
    }
    updates.push(args);
    if (options.failUpdate) throw new Error('update failed');
    return '';
  };
  return { docker: () => docker, updates, state };
}

/** Moves fake time to the next try of an outage and waits for the write it starts. */
async function nextTry(cores: RendererCores): Promise<void> {
  jest.advanceTimersByTime(60_000);
  await cores.close();
}

describe('RendererCores', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('runs the renderer on the held cores', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, '198.19.0.3').pin(new Set([2, 3]), async () => 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '2-3', 'rendererid']]);
  });

  it('runs the renderer on all of Docker’s cores when none is held', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, '198.19.0.3').pin(new Set(), async () => 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '0-7', 'rendererid']]);
  });

  it('finds the renderer by its name when the host is a name', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, 'swarmloop-renderer-1').pin(new Set([1]), async () => 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '1', 'rendererid']]);
  });

  it('writes one after another, each with the set as it is when that write runs', async () => {
    const updates: string[] = [];
    let openFirst: () => void = () => undefined;
    let inspected = 0;
    const docker: DockerRunner = async (args) => {
      if (args[0] === 'network') {
        inspected += 1;
        if (inspected === 1) await new Promise<void>((resolve) => (openFirst = resolve));
        return listing;
      }
      updates.push(args[2] ?? '');
      return '';
    };
    const cores = new RendererCores(() => docker, '198.19.0.3');
    const held = new Set([4, 5]);
    const first = cores.pin(held, async () => 8);
    await new Promise((resolve) => setImmediate(resolve));
    held.clear();
    held.add(6);
    const second = cores.pin(held, async () => 8);
    await new Promise((resolve) => setImmediate(resolve));
    openFirst();
    await Promise.all([first, second]);
    expect(updates).toEqual(['4-5', '6']);
  });

  it('writes to the renderer container that is on the network now', async () => {
    const lists = ['rendererid', 'recreatedid'].map((id) =>
      JSON.stringify({ [id]: { Name: 'swarmloop-renderer-1', IPv4Address: '198.19.0.3/24' } }),
    );
    const updated: string[] = [];
    const docker: DockerRunner = async (args) => {
      if (args[0] === 'network') return lists[updated.length] ?? '{}';
      updated.push(args[3] ?? '');
      return '';
    };
    const cores = new RendererCores(() => docker, '198.19.0.3');
    await cores.pin(new Set([2]), async () => 8);
    await cores.pin(new Set([2]), async () => 8);
    expect(updated).toEqual(['rendererid', 'recreatedid']);
  });

  it('writes nothing without a renderer host, a render network, a matching container or Docker’s cores', async () => {
    const withoutHost = fakeDocker({ listing });
    await new RendererCores(withoutHost.docker, undefined).pin(new Set([1]), async () => 8);
    const withoutNetwork = fakeDocker();
    await new RendererCores(withoutNetwork.docker, '198.19.0.3').pin(new Set([1]), async () => 8);
    const withoutMatch = fakeDocker({ listing });
    await new RendererCores(withoutMatch.docker, '198.19.0.9').pin(new Set([1]), async () => 8);
    const withoutCpus = fakeDocker({ listing });
    await new RendererCores(withoutCpus.docker, '198.19.0.3').pin(new Set(), async () => undefined);
    expect([withoutHost, withoutNetwork, withoutMatch, withoutCpus].map((docker) => docker.updates)).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });

  it('applies a write lost to an outage with the holds as they are once docker answers', async () => {
    const { docker, updates, state } = fakeDocker({ listing });
    const cores = new RendererCores(docker, '198.19.0.3');
    const held = new Set([4, 5]);
    await cores.pin(held, async () => 8);
    state.down = true;
    held.clear();
    await cores.pin(held, async () => 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '4-5', 'rendererid']]);
    state.down = false;
    await nextTry(cores);
    expect(updates.at(-1)).toEqual(['update', '--cpuset-cpus', '0-7', 'rendererid']);
  });

  it('applies only the latest wanted set after an outage', async () => {
    const { docker, updates, state } = fakeDocker({ listing });
    const cores = new RendererCores(docker, '198.19.0.3');
    state.down = true;
    await cores.pin(new Set([1]), async () => 8);
    await cores.pin(new Set([2, 3]), async () => 8);
    state.down = false;
    await nextTry(cores);
    expect(updates).toEqual([['update', '--cpuset-cpus', '2-3', 'rendererid']]);
  });

  it('tries again after a failed render network lookup during an outage', async () => {
    const { docker, updates, state } = fakeDocker({ listing });
    const cores = new RendererCores(docker, '198.19.0.3');
    state.down = true;
    await cores.pin(new Set([4, 5]), async () => 8);
    expect(updates).toEqual([]);
    state.down = false;
    await nextTry(cores);
    expect(updates).toEqual([['update', '--cpuset-cpus', '4-5', 'rendererid']]);
  });

  it('writes nothing and tries nothing again outside compose', async () => {
    const { docker, updates } = fakeDocker();
    const cores = new RendererCores(docker, '198.19.0.3');
    await cores.pin(new Set([4, 5]), async () => 8);
    await nextTry(cores);
    expect(updates).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not make a hold wait for a retry that docker has not answered', async () => {
    const hung = gate();
    const updates: string[][] = [];
    let lookups = 0;
    const docker: DockerRunner = async (args) => {
      if (args[0] === 'network') {
        lookups += 1;
        if (lookups === 1) throw new Error('docker is down');
        if (lookups === 2) await hung.passed;
        return listing;
      }
      updates.push(args);
      return '';
    };
    const cores = new RendererCores(() => docker, '198.19.0.3');
    await cores.pin(new Set([1]), async () => 8);
    jest.advanceTimersByTime(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    await cores.pin(new Set([2]), async () => 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '2', 'rendererid']]);
    hung.open();
    await cores.close();
    expect(updates).toHaveLength(1);
  });

  it('writes the wanted set again when a retry’s update lands after a newer write', async () => {
    const retryUpdate = gate();
    const updates: string[] = [];
    let lookups = 0;
    let sent = 0;
    const docker: DockerRunner = async (args) => {
      if (args[0] === 'network') {
        lookups += 1;
        if (lookups === 1) throw new Error('docker is down');
        return listing;
      }
      sent += 1;
      if (sent === 1) await retryUpdate.passed;
      updates.push(args[2] ?? '');
      return '';
    };
    const cores = new RendererCores(() => docker, '198.19.0.3');
    const held = new Set([1]);
    await cores.pin(held, async () => 8);
    held.clear();
    jest.advanceTimersByTime(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    held.add(2);
    held.add(3);
    await cores.pin(held, async () => 8);
    expect(updates).toEqual(['2-3']);
    retryUpdate.open();
    await cores.close();
    expect(updates.at(-1)).toBe('2-3');
  });

  it('close waits for a write in progress and refuses a later one', async () => {
    const opened = gate();
    const calls: string[][] = [];
    const updates: string[][] = [];
    const docker: DockerRunner = async (args) => {
      calls.push(args);
      if (args[0] === 'network') return listing;
      await opened.passed;
      updates.push(args);
      return '';
    };
    const cores = new RendererCores(() => docker, '198.19.0.3');
    void cores.pin(new Set([1]), async () => 8);
    await new Promise((resolve) => setImmediate(resolve));
    let closed = false;
    const closing = cores.close().then(() => (closed = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    opened.open();
    await closing;
    expect(updates).toEqual([['update', '--cpuset-cpus', '1', 'rendererid']]);
    const made = calls.length;
    await expect(cores.pin(new Set([2]), async () => 8)).resolves.toBeUndefined();
    expect(calls).toHaveLength(made);
  });

  describe('container', () => {
    it('names the renderer container for its address and for its name', async () => {
      const { docker } = fakeDocker({ listing });
      expect(await new RendererCores(docker, '198.19.0.3').container()).toBe('swarmloop-renderer-1');
      expect(await new RendererCores(docker, 'swarmloop-renderer-1').container()).toBe('swarmloop-renderer-1');
    });

    it('is undefined without a render network, a matching container or a host', async () => {
      const withoutNetwork = fakeDocker();
      const withoutMatch = fakeDocker({ listing });
      expect(await new RendererCores(withoutNetwork.docker, '198.19.0.3').container()).toBeUndefined();
      expect(await new RendererCores(withoutMatch.docker, '198.19.0.9').container()).toBeUndefined();
      expect(await new RendererCores(withoutMatch.docker, undefined).container()).toBeUndefined();
    });

    it('is undefined when the listing cannot be read, and never rejects', async () => {
      const { docker } = fakeDocker({ listing: 'not json' });
      await expect(new RendererCores(docker, '198.19.0.3').container()).resolves.toBeUndefined();
    });
  });

  it('resolves when docker fails to update, so a hold never fails a check', async () => {
    const { docker } = fakeDocker({ listing, failUpdate: true });
    await expect(new RendererCores(docker, '198.19.0.3').pin(new Set([1]), async () => 8)).resolves.toBeUndefined();
  });
});
