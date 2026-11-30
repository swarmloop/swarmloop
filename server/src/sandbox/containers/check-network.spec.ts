import { CHECK_NETWORK_PATTERN, CheckNetworks } from './check-network';
import { EGRESS_CONTAINER, type Egress } from './egress';

function setup(options: { egress?: boolean; listed?: string } = {}) {
  const calls: string[][] = [];
  const events: string[] = [];
  const docker = jest.fn((args: string[]) => {
    calls.push(args);
    events.push(args.slice(0, 2).join(' '));
    if (args[0] === 'network' && args[1] === 'ls') {
      return Promise.resolve(options.listed ?? '');
    }
    if (args[0] === 'inspect') {
      return Promise.resolve('10.9.0.7\n');
    }
    return Promise.resolve('');
  });
  const ensure = jest.fn(() => {
    events.push('ensure');
    return Promise.resolve();
  });
  const egress = options.egress === false ? null : ({ ensure } as unknown as Egress);
  return { networks: new CheckNetworks({ docker, egress: () => egress }), calls, events, docker };
}

describe('CheckNetworks', () => {
  it('creates an internal network and joins the egress proxy to it before the call runs', async () => {
    const { networks, calls, events } = setup();
    let seen = '';
    await networks.withNetwork('run-1', (network) => {
      seen = network.name;
      events.push('use');
      return Promise.resolve();
    });
    expect(seen).toMatch(CHECK_NETWORK_PATTERN);
    expect(seen).toMatch(/^swarmloop-check-run-1-\d+$/);
    expect(calls).toContainEqual(['network', 'create', '--internal', seen]);
    expect(calls).toContainEqual(['network', 'connect', seen, EGRESS_CONTAINER]);
    expect(events.indexOf('network connect')).toBeLessThan(events.indexOf('use'));
    expect(events.indexOf('ensure')).toBeLessThan(events.indexOf('network create'));
  });

  it('disconnects the proxy and removes the network after the call', async () => {
    const { networks, calls } = setup();
    const name = await networks.withNetwork('run-1', (network) => Promise.resolve(network.name));
    expect(calls.slice(-2)).toEqual([
      ['network', 'disconnect', '--force', name, EGRESS_CONTAINER],
      ['network', 'rm', name],
    ]);
  });

  it('removes the network when the call fails, and rethrows the failure', async () => {
    const { networks, calls } = setup();
    let name = '';
    await expect(
      networks.withNetwork('run-1', (network) => {
        name = network.name;
        return Promise.reject(new Error('serve died'));
      }),
    ).rejects.toThrow('serve died');
    expect(calls).toContainEqual(['network', 'rm', name]);
  });

  it('keeps the failure of the call when the network cannot be removed', async () => {
    const { networks, docker } = setup();
    docker.mockImplementation((args: string[]) =>
      args[1] === 'rm' || args[1] === 'disconnect' ? Promise.reject(new Error('busy')) : Promise.resolve(''),
    );
    await expect(networks.withNetwork('run-1', () => Promise.reject(new Error('serve died')))).rejects.toThrow(
      'serve died',
    );
  });

  it('removes the leftovers of the same key first, and no other key', async () => {
    const { networks, calls } = setup({
      listed: 'swarmloop-check-run-1-4\nswarmloop-check-run-1-b-2\nswarmloop-check-run-12-1\n',
    });
    await networks.withNetwork('run-1', () => Promise.resolve());
    const removed = calls.filter((call) => call[1] === 'rm').map((call) => call[2]);
    expect(removed[0]).toBe('swarmloop-check-run-1-4');
    expect(removed).not.toContain('swarmloop-check-run-1-b-2');
    expect(removed).not.toContain('swarmloop-check-run-12-1');
    const create = calls.findIndex((call) => call[1] === 'create');
    expect(calls.findIndex((call) => call[1] === 'rm')).toBeLessThan(create);
  });

  it('gives each call a network of its own', async () => {
    const { networks } = setup();
    const first = await networks.withNetwork('run-1', (network) => Promise.resolve(network.name));
    const second = await networks.withNetwork('run-1', (network) => Promise.resolve(network.name));
    expect(second).not.toBe(first);
  });

  it('reads the address of a container on the network', async () => {
    const { networks, calls } = setup();
    const address = await networks.withNetwork('run-1', (network) => network.addressOf('swarmloop-run-1-serve'));
    expect(address).toBe('10.9.0.7');
    const inspect = calls.find((call) => call[0] === 'inspect');
    expect(inspect?.[2]).toContain('.IPAddress');
    expect(inspect?.[2]).toContain('swarmloop-check-run-1-');
  });

  it('throws before any docker call when the egress proxy is off', async () => {
    const { networks, docker } = setup({ egress: false });
    await expect(networks.withNetwork('run-1', () => Promise.resolve())).rejects.toThrow('egress proxy');
    expect(docker).not.toHaveBeenCalled();
  });
});
