import type { DockerRunner } from '../containers/run-containers';
import { RENDER_NETWORK } from '../containers/egress';
import { RendererCores } from './renderer-cores';

const listing = JSON.stringify({
  proxyid: { Name: 'proxy', IPv4Address: '198.19.0.2/24' },
  rendererid: { Name: 'swarmloop-renderer-1', IPv4Address: '198.19.0.3/24' },
});

/** A docker fake that lists `listing` for the render network and records every other call. */
function fakeDocker(options: { listing?: string; failUpdate?: boolean } = {}) {
  const updates: string[][] = [];
  const docker: DockerRunner = async (args) => {
    if (args[0] === 'network') {
      if (!args.includes(RENDER_NETWORK) || options.listing === undefined) throw new Error('no such network');
      return options.listing;
    }
    updates.push(args);
    if (options.failUpdate) throw new Error('update failed');
    return '';
  };
  return { docker: () => docker, updates };
}

describe('RendererCores', () => {
  it('runs the renderer on the held cores', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, '198.19.0.3').pin(new Set([2, 3]), 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '2-3', 'rendererid']]);
  });

  it('runs the renderer on all of Docker’s cores when none is held', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, '198.19.0.3').pin(new Set(), 8);
    expect(updates).toEqual([['update', '--cpuset-cpus', '0-7', 'rendererid']]);
  });

  it('finds the renderer by its name when the host is a name', async () => {
    const { docker, updates } = fakeDocker({ listing });
    await new RendererCores(docker, 'swarmloop-renderer-1').pin(new Set([1]), 8);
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
    const first = cores.pin(held, 8);
    await new Promise((resolve) => setImmediate(resolve));
    held.clear();
    held.add(6);
    const second = cores.pin(held, 8);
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
    await cores.pin(new Set([2]), 8);
    await cores.pin(new Set([2]), 8);
    expect(updated).toEqual(['rendererid', 'recreatedid']);
  });

  it('writes nothing without a renderer host, a render network, a matching container or Docker’s cores', async () => {
    const withoutHost = fakeDocker({ listing });
    await new RendererCores(withoutHost.docker, undefined).pin(new Set([1]), 8);
    const withoutNetwork = fakeDocker();
    await new RendererCores(withoutNetwork.docker, '198.19.0.3').pin(new Set([1]), 8);
    const withoutMatch = fakeDocker({ listing });
    await new RendererCores(withoutMatch.docker, '198.19.0.9').pin(new Set([1]), 8);
    const withoutCpus = fakeDocker({ listing });
    await new RendererCores(withoutCpus.docker, '198.19.0.3').pin(new Set(), undefined);
    expect([withoutHost, withoutNetwork, withoutMatch, withoutCpus].map((docker) => docker.updates)).toEqual([
      [],
      [],
      [],
      [],
    ]);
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
    await expect(new RendererCores(docker, '198.19.0.3').pin(new Set([1]), 8)).resolves.toBeUndefined();
  });
});
