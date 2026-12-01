import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { CHECK_NETWORK_PATTERN, CheckNetworks } from './check-network';
import { EGRESS_CONTAINER, type Egress } from './egress';

function setup(options: { egress?: boolean; listed?: string; down?: boolean } = {}) {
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
  const outage = new SwarmloopError('docker is not running', { code: ERROR_CODES.DOCKER_UNAVAILABLE });
  const ready = () => (options.down ? Promise.reject(outage) : Promise.resolve());
  return { networks: new CheckNetworks({ docker, egress: () => egress, ready }), calls, events, docker };
}

describe('CheckNetworks', () => {
  it('creates an internal network and joins the egress proxy to it before the call runs', async () => {
    const { networks, calls, events } = setup();
    let seen = '';
    await networks.withNetwork('run-1', 'codex', (network) => {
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
    const name = await networks.withNetwork('run-1', 'codex', (network) => Promise.resolve(network.name));
    expect(calls.slice(-2)).toEqual([
      ['network', 'disconnect', '--force', name, EGRESS_CONTAINER],
      ['network', 'rm', name],
    ]);
  });

  it('removes the network when the call fails, and rethrows the failure', async () => {
    const { networks, calls } = setup();
    let name = '';
    await expect(
      networks.withNetwork('run-1', 'codex', (network) => {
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
    await expect(networks.withNetwork('run-1', 'codex', () => Promise.reject(new Error('serve died')))).rejects.toThrow(
      'serve died',
    );
  });

  it('removes the leftovers of the same key first, and no other key', async () => {
    const { networks, calls } = setup({
      listed: 'swarmloop-check-run-1-4\nswarmloop-check-run-1-b-2\nswarmloop-check-run-12-1\n',
    });
    await networks.withNetwork('run-1', 'codex', () => Promise.resolve());
    const removed = calls.filter((call) => call[1] === 'rm').map((call) => call[2]);
    expect(removed[0]).toBe('swarmloop-check-run-1-4');
    expect(removed).not.toContain('swarmloop-check-run-1-b-2');
    expect(removed).not.toContain('swarmloop-check-run-12-1');
    const create = calls.findIndex((call) => call[1] === 'create');
    expect(calls.findIndex((call) => call[1] === 'rm')).toBeLessThan(create);
  });

  it('keeps the network of a call that is still running when another call of the same key starts', async () => {
    const { networks, calls, docker } = setup();
    const existing = new Set(['swarmloop-check-run-1-9']);
    docker.mockImplementation((args: string[]) => {
      calls.push(args);
      if (args[1] === 'ls') return Promise.resolve([...existing].join('\n'));
      if (args[1] === 'create') existing.add(args[3]);
      if (args[1] === 'rm') existing.delete(args[2]);
      return Promise.resolve('');
    });
    let firstName = '';
    let second = '';
    await networks.withNetwork('run-1', 'codex', async (first) => {
      firstName = first.name;
      second = await networks.withNetwork('run-1', 'codex', (network) => Promise.resolve(network.name));
      expect(existing.has(firstName)).toBe(true);
    });
    const removed = calls.filter((call) => call[1] === 'rm').map((call) => call[2]);
    expect(removed.slice(0, 2)).toEqual(['swarmloop-check-run-1-9', second]);
    expect(removed.indexOf(firstName)).toBe(removed.length - 1);
    expect(calls.filter((call) => call[1] === 'disconnect' && call[3] === firstName)).toHaveLength(1);
  });

  it('gives each call a network of its own', async () => {
    const { networks } = setup();
    const first = await networks.withNetwork('run-1', 'codex', (network) => Promise.resolve(network.name));
    const second = await networks.withNetwork('run-1', 'codex', (network) => Promise.resolve(network.name));
    expect(second).not.toBe(first);
  });

  it('reads the address of a container on the network', async () => {
    const { networks, calls } = setup();
    const address = await networks.withNetwork('run-1', 'codex', (network) =>
      network.addressOf('swarmloop-run-1-serve'),
    );
    expect(address).toBe('10.9.0.7');
    const inspect = calls.find((call) => call[0] === 'inspect');
    expect(inspect?.[2]).toContain('.IPAddress');
    expect(inspect?.[2]).toContain('swarmloop-check-run-1-');
  });

  it('reads the address of the egress proxy on the network', async () => {
    const { networks, calls } = setup();
    const address = await networks.withNetwork('run-1', 'codex', (network) => network.egressAddress());
    expect(address).toBe('10.9.0.7');
    const inspect = calls.find((call) => call[0] === 'inspect');
    expect(inspect?.[2]).toContain('swarmloop-check-run-1-');
    expect(inspect?.[3]).toBe(EGRESS_CONTAINER);
  });

  it('throws before any docker call when the egress proxy is off', async () => {
    const { networks, docker } = setup({ egress: false });
    await expect(networks.withNetwork('run-1', 'codex', () => Promise.resolve())).rejects.toThrow('egress proxy');
    expect(docker).not.toHaveBeenCalled();
  });

  describe.each([
    ['create', 'docker network create swarmloop-check-run-1-1'],
    ['connect', `docker network connect swarmloop-check-run-1-1 ${EGRESS_CONTAINER}`],
  ])('when docker network %s fails', (verb, command) => {
    const fail = (docker: jest.Mock, calls: string[][]) =>
      docker.mockImplementation((args: string[]) => {
        calls.push(args);
        return args[1] === verb ? Promise.reject(new Error('daemon gone')) : Promise.resolve('');
      });

    it('throws the docker outage when docker does not answer, and still drops the network', async () => {
      const { networks, docker, calls } = setup({ down: true });
      fail(docker, calls);
      await expect(networks.withNetwork('run-1', 'codex', () => Promise.resolve())).rejects.toMatchObject({
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
      });
      expect(calls).toContainEqual(['network', 'rm', 'swarmloop-check-run-1-1']);
    });

    it('throws a plain error naming the command when docker answers, and still drops the network', async () => {
      const { networks, docker, calls } = setup();
      fail(docker, calls);
      const error: unknown = await networks
        .withNetwork('run-1', 'codex', () => Promise.resolve())
        .catch((caught: unknown) => caught);
      expect((error as SwarmloopError).code).not.toBe(ERROR_CODES.DOCKER_UNAVAILABLE);
      expect((error as SwarmloopError).message).toContain(command);
      expect((error as SwarmloopError).message).toContain('daemon gone');
      expect(calls).toContainEqual(['network', 'rm', 'swarmloop-check-run-1-1']);
    });
  });
});
