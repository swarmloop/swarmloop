import * as Crypto from 'crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import { callDoorFile } from '../launch/service-names';
import { egressEnv } from './proxy/egress-env';
import {
  CDP_DOOR_PORT,
  EGRESS_CONTAINER,
  EGRESS_IP,
  EGRESS_NETWORK,
  EGRESS_SUBNET,
  RENDER_NETWORK,
  RENDER_PROXY_IP,
  Egress,
  egressMode,
  isLeaseIp,
} from './egress';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof Crypto>('crypto');
  return { ...actual, randomInt: jest.fn(actual.randomInt) };
});

const ARGS_LABEL_PREFIX = 'swarmloop.args=';
/**
 * A policy a crashed server left behind. Its address is never drawn by `writeAddressLease`, so a new lease cannot take
 * its name.
 */
const STALE_POLICY = '198.18.0.9.json';

interface State {
  network?: { internal: boolean; subnet: string };
  image?: string;
  proxy?: { running: boolean; ip: string; bridge: boolean; args?: string };
  attached?: string[];
  /** The render network compose made: whether the proxy is already on it. */
  render?: { proxyOn: boolean };
}

function fakeDocker(state: State) {
  const calls: string[][] = [];
  const docker = jest.fn((args: string[]) => {
    calls.push(args);
    const [first, second] = args;
    if (first === 'network' && second === 'inspect' && args.includes(RENDER_NETWORK)) {
      if (!state.render) {
        return Promise.reject(new Error('No such network'));
      }
      const containers = state.render.proxyOn
        ? { abc: { Name: EGRESS_CONTAINER } }
        : { def: { Name: 'swarmloop-server' } };
      return Promise.resolve(`${JSON.stringify(containers)}\n`);
    }
    if (first === 'network' && second === 'inspect' && args.includes('{{json .Containers}}')) {
      const containers = Object.fromEntries(
        (state.attached ?? []).map((ip, index) => [`c${index}`, { IPv4Address: `${ip}/16` }]),
      );
      return Promise.resolve(`${JSON.stringify(containers)}\n`);
    }
    if (first === 'network' && second === 'inspect') {
      return state.network
        ? Promise.resolve(
            `${JSON.stringify(state.network.internal)} ${JSON.stringify([{ Subnet: state.network.subnet }])}\n`,
          )
        : Promise.reject(new Error('No such network'));
    }
    if (first === 'network' && second === 'create') {
      state.network = { internal: args.includes('--internal'), subnet: args[args.indexOf('--subnet') + 1] ?? '' };
      return Promise.resolve('');
    }
    if (first === 'image') {
      return state.image ? Promise.resolve(`${state.image}\n`) : Promise.reject(new Error('No such image'));
    }
    if (first === 'inspect') {
      if (!state.proxy) {
        return Promise.reject(new Error('No such container'));
      }
      const networks: Record<string, { IPAddress: string }> = { [EGRESS_NETWORK]: { IPAddress: state.proxy.ip } };
      if (state.proxy.bridge) {
        networks.bridge = { IPAddress: '172.17.0.5' };
      }
      return Promise.resolve(
        `${JSON.stringify(state.proxy.running)} ${JSON.stringify(state.proxy.args === undefined ? {} : { 'swarmloop.args': state.proxy.args })} ${JSON.stringify(networks)}\n`,
      );
    }
    if (first === 'logs') {
      return Promise.resolve(
        state.proxy?.running
          ? ['3128', '3129', String(CDP_DOOR_PORT), ...Array.from({ length: 32 }, (_, at) => String(3200 + at))]
              .map((port) => `{"event":"listening","port":${port}}\n`)
              .join('')
          : '',
      );
    }
    if (first === 'rm') {
      delete state.proxy;
      return Promise.resolve('');
    }
    if (first === 'run') {
      state.proxy = {
        running: true,
        ip: args[args.indexOf('--ip') + 1] ?? '',
        bridge: false,
        args: args.find((arg) => arg.startsWith(ARGS_LABEL_PREFIX))?.slice(ARGS_LABEL_PREFIX.length),
      };
      return Promise.resolve('id\n');
    }
    if (first === 'network' && second === 'connect' && state.proxy) {
      state.proxy.bridge = true;
    }
    return Promise.resolve('');
  });
  return { docker, calls };
}

function setup(
  state: State,
  now = 1_000,
  users: { uid: number; own: number; startMs?: number } = { uid: 501, own: 501 },
  /** The policies directory of an earlier server, and where the daemon sees the server's directories. */
  place: { policyDir?: string; host?: string } = {},
) {
  const policyDir = place.policyDir ?? join(mkdtempSync(join(tmpdir(), 'swarmloop-egress-')), 'egress');
  const fake = fakeDocker(state);
  let clock = now;
  const egress = new Egress({
    docker: fake.docker,
    policyDir,
    resolveMount: (mount) => Promise.resolve({ ...mount, daemonPath: `/${place.host ?? 'host'}${mount.hostPath}` }),
    now: () => clock,
    ...users,
  });
  return { egress, policyDir, ...fake, tick: (ms: number) => (clock += ms) };
}

/** The label of a proxy that a first server started, and the policies directory it used. */
async function startedProxy(): Promise<{ label: string; policyDir: string }> {
  const state: State = { image: 'sha256:abc' };
  const first = setup(state);
  await first.egress.ensure();
  return { label: state.proxy?.args ?? '', policyDir: first.policyDir };
}

/** A label of a proxy started with other arguments: the list of the label, changed. */
function changeArgs(label: string, change: (items: string[]) => string[]): string {
  return JSON.stringify(change(JSON.parse(label) as string[]));
}

describe('Egress', () => {
  it('creates the internal network and starts a hardened proxy on its fixed address', async () => {
    const { egress, calls, policyDir } = setup({ image: 'sha256:abc' });
    await egress.ensure();
    expect(calls).toContainEqual(['network', 'create', '--internal', '--subnet', EGRESS_SUBNET, EGRESS_NETWORK]);
    const run = calls.find((call) => call[0] === 'run') ?? [];
    expect(run).toEqual(
      expect.arrayContaining([
        '--read-only',
        '--cap-drop',
        'ALL',
        'no-new-privileges',
        '--user',
        '501:501',
        '--ip',
        EGRESS_IP,
      ]),
    );
    expect(run.join(' ')).toContain(`type=bind,src=/host${policyDir},dst=/policies,readonly=false`);
    expect(run.join(' ')).not.toContain('readonly=true');
    expect(run).toEqual(
      expect.arrayContaining(['EGRESS_LEASE_PORTS=3200-3231', `EGRESS_RENDER_ADDRESS=${RENDER_PROXY_IP}`]),
    );
    const labels = run.filter((arg) => arg.startsWith('swarmloop.'));
    expect(labels).toHaveLength(1);
    const started = JSON.parse(labels[0]?.slice(ARGS_LABEL_PREFIX.length) ?? '[]') as string[];
    expect(started[0]).toBe('sha256:abc');
    expect(started).toEqual(
      expect.arrayContaining([
        'EGRESS_LEASE_PORTS=3200-3231',
        `type=bind,src=/host${policyDir},dst=/policies,readonly=false`,
      ]),
    );
    expect(started[started.indexOf('--user') + 1]).toBe('501:501');
    expect(calls).toContainEqual(['network', 'connect', 'bridge', EGRESS_CONTAINER]);
  });

  it('mounts the policies from a volume subpath when the server keeps them in a volume', async () => {
    const state: State = { image: 'sha256:abc' };
    const fake = fakeDocker(state);
    const egress = new Egress({
      docker: fake.docker,
      policyDir: join(mkdtempSync(join(tmpdir(), 'swarmloop-egress-')), 'egress'),
      resolveMount: (mount) => Promise.resolve({ ...mount, volume: 'swarmloop-data', volumeSubpath: 'egress' }),
      now: () => 1_000,
      uid: 501,
      own: 501,
    });
    await egress.ensure();
    const run = fake.calls.find((call) => call[0] === 'run') ?? [];
    expect(run).toContain('type=volume,src=swarmloop-data,volume-subpath=egress,dst=/policies,readonly=false');
  });

  it('connects the proxy to the render network at its address when compose made it', async () => {
    const { egress, calls } = setup({ image: 'sha256:abc', render: { proxyOn: false } });
    await egress.ensure();
    expect(calls).toContainEqual(['network', 'connect', '--ip', '198.19.0.2', RENDER_NETWORK, EGRESS_CONTAINER]);
  });

  it('still starts sandboxes when the proxy cannot join the render network', async () => {
    const { egress, docker } = setup({ image: 'sha256:abc', render: { proxyOn: false } });
    const original = docker.getMockImplementation();
    docker.mockImplementation((args: string[]) =>
      args.includes(RENDER_NETWORK) && args[1] === 'connect'
        ? Promise.reject(new Error('address in use'))
        : original!(args),
    );
    await expect(egress.ensure()).resolves.toBeUndefined();
  });

  it('does not connect the proxy to the render network twice', async () => {
    const { egress, calls } = setup({ image: 'sha256:abc', render: { proxyOn: true } });
    await egress.ensure();
    expect(calls.some((call) => call.includes(RENDER_NETWORK) && call[1] === 'connect')).toBe(false);
  });

  it('starts without the render network when there is none', async () => {
    const { egress, calls } = setup({ image: 'sha256:abc' });
    await egress.ensure();
    expect(calls.some((call) => call.includes(RENDER_NETWORK) && call[1] === 'connect')).toBe(false);
  });

  it("leaves a running proxy started with this server's arguments alone", async () => {
    const state: State = { image: 'sha256:abc' };
    const first = setup(state);
    await first.egress.ensure();
    const second = setup(state, 1_000, undefined, { policyDir: first.policyDir });
    await second.egress.ensure();
    expect(second.calls.some((call) => call[0] === 'run' || call[0] === 'rm')).toBe(false);
  });

  it('runs the proxy unprivileged when a root server hands it the policies', async () => {
    const me = process.getuid?.() ?? 0;
    const state: State = { image: 'sha256:abc' };
    const { egress, calls, policyDir } = setup(state, 1_000, { uid: me, own: 0 });
    const lease = await egress.lease({ hosts: ['api.openai.com'] });
    const run = calls.find((call) => call[0] === 'run') ?? [];
    expect(run[run.indexOf('--user') + 1]).toBe(`${me}:${me}`);
    const started = JSON.parse(state.proxy?.args ?? '[]') as string[];
    expect(started[started.indexOf('--user') + 1]).toBe(`${me}:${me}`);
    expect(statSync(join(policyDir, `${lease.ip}.json`)).uid).toBe(me);
  });

  (process.getuid?.() === 0 ? it.skip : it)(
    'keeps the proxy as root when the policies cannot be handed over',
    async () => {
      const { egress, calls } = setup({ image: 'sha256:abc' }, 1_000, { uid: 4242, own: 0 });
      await egress.lease({ hosts: ['api.openai.com'] });
      const run = calls.find((call) => call[0] === 'run') ?? [];
      expect(run[run.indexOf('--user') + 1]).toBe('0:0');
    },
  );

  it('starts the proxy again after a rebuild of its image, a change of its user, a stop or when it lost its way out', async () => {
    const { label, policyDir } = await startedProxy();
    const current = { running: true, ip: EGRESS_IP, bridge: true, args: label };
    for (const proxy of [
      { ...current, args: changeArgs(label, (items) => ['sha256:old', ...items.slice(1)]) },
      { ...current, bridge: false },
      { ...current, running: false },
      { ...current, args: changeArgs(label, (items) => items.map((item) => (item === '501:501' ? '0:0' : item))) },
      { ...current, args: undefined },
      { ...current, ip: '198.18.0.9' },
    ]) {
      const { egress, calls } = setup({ image: 'sha256:abc', proxy }, 1_000, undefined, { policyDir });
      await egress.ensure();
      expect(calls.filter((call) => call[0] === 'run')).toHaveLength(1);
    }
  });

  it('starts the proxy again when an older server started it with other arguments of the same image', async () => {
    const { label, policyDir } = await startedProxy();
    const older = changeArgs(label, (items) =>
      items.filter(
        (item, at) => !(item.startsWith('EGRESS_') || (item === '-e' && items[at + 1]?.startsWith('EGRESS_'))),
      ),
    );
    const state: State = {
      image: 'sha256:abc',
      proxy: { running: true, ip: EGRESS_IP, bridge: true, args: older },
    };
    const { egress, calls } = setup(state, 1_000, undefined, { policyDir });
    await egress.ensure();
    expect(calls.filter((call) => call[0] === 'rm')).toEqual([['rm', '-f', '-v', EGRESS_CONTAINER]]);
    const runs = calls.filter((call) => call[0] === 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual(
      expect.arrayContaining(['EGRESS_LEASE_PORTS=3200-3231', `EGRESS_RENDER_ADDRESS=${RENDER_PROXY_IP}`]),
    );
    expect(state.proxy?.args).toBe(label);
  });

  it('starts the proxy again when its policies path changed and its image did not', async () => {
    const state: State = { image: 'sha256:abc' };
    const first = setup(state);
    await first.egress.ensure();
    const second = setup(state, 1_000, undefined, { policyDir: first.policyDir, host: 'other' });
    await second.egress.ensure();
    expect(second.calls.filter((call) => call[0] === 'rm')).toHaveLength(1);
    expect(second.calls.filter((call) => call[0] === 'run')).toHaveLength(1);
  });

  it('refuses a network of that name that has a way out', async () => {
    const { egress } = setup({ network: { internal: false, subnet: EGRESS_SUBNET }, image: 'sha256:abc' });
    await expect(egress.ensure()).rejects.toThrow('is not internal');
  });

  it('waits until the new proxy listens, and says why when it never does', async () => {
    jest.useFakeTimers();
    try {
      const state: State = { image: 'sha256:abc' };
      const { egress, docker } = setup(state, 1_000, { uid: 501, own: 501, startMs: 300 });
      const listen = docker.getMockImplementation();
      docker.mockImplementation((args: string[]) =>
        args[0] === 'logs'
          ? Promise.resolve('Error: EACCES: permission denied\n')
          : (listen?.(args) ?? Promise.resolve('')),
      );
      const failed = expect(egress.ensure()).rejects.toThrow('does not listen: Error: EACCES');
      await jest.advanceTimersByTimeAsync(400);
      await failed;
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops the policy of a container that is gone once it is no longer fresh', async () => {
    const state: State = { image: 'sha256:abc' };
    const { egress, policyDir, tick } = setup(state);
    const gone = await egress.lease({ hosts: ['api.openai.com'] });
    const alive = await egress.lease({ hosts: ['api.openai.com'] });
    state.attached = [alive.ip];
    const fresh = await egress.lease({ hosts: ['api.openai.com'] });
    expect(readdirSync(policyDir)).toHaveLength(3);
    tick(11 * 60_000);
    await egress.lease({ hosts: ['api.openai.com'] });
    const left = readdirSync(policyDir);
    expect(left).not.toContain(`${gone.ip}.json`);
    expect(left).not.toContain(`${fresh.ip}.json`);
    expect(left).toContain(`${alive.ip}.json`);
    expect(left).toHaveLength(2);
  });

  it('brings a removed proxy back for the next lease', async () => {
    const state: State = { image: 'sha256:abc' };
    const { egress, calls } = setup(state);
    await egress.lease({ hosts: ['api.openai.com'] });
    delete state.proxy;
    await egress.lease({ hosts: ['api.openai.com'] });
    expect(calls.filter((call) => call[0] === 'run')).toHaveLength(2);
  });

  it('says how to build a missing proxy image and tries again next time', async () => {
    const state: State = {};
    const { egress } = setup(state);
    await expect(egress.ensure()).rejects.toThrow(SwarmloopError);
    state.image = 'sha256:abc';
    await expect(egress.ensure()).resolves.toBeUndefined();
  });

  it('writes one private policy per address before the container starts, and removes it at the end', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const leases = await Promise.all(Array.from({ length: 20 }, () => egress.lease({ hosts: ['registry.npmjs.org'] })));
    expect(new Set(leases.map((lease) => lease.ip)).size).toBe(20);
    expect(leases.every((lease) => isLeaseIp(lease.ip))).toBe(true);
    const first = leases[0];
    const file = join(policyDir, `${first?.ip}.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ hosts: ['registry.npmjs.org'] });
    first?.release();
    expect(readdirSync(policyDir)).toHaveLength(19);
  });

  it('gives two leases at once two ports, each with a private policy of its hosts and run', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const [first, second] = await Promise.all([
      egress.leasePort({ hosts: ['fonts.example'], run: 'run-1' }),
      egress.leasePort({ hosts: ['cdn.example'], run: 'run-2' }),
    ]);
    expect([first.proxy, second.proxy].sort()).toEqual([
      `http://${RENDER_PROXY_IP}:3200`,
      `http://${RENDER_PROXY_IP}:3201`,
    ]);
    const file = join(policyDir, `port-${first.proxy.endsWith(':3200') ? 3200 : 3201}.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject(
      first.proxy.endsWith(':3200')
        ? { hosts: ['fonts.example'], run: 'run-1' }
        : { hosts: ['cdn.example'], run: 'run-2' },
    );
    expect(readdirSync(policyDir).sort()).toEqual(['port-3200.json', 'port-3201.json']);
  });

  /** Font files of a project's repository, as the server holds them: one real path each. */
  function fontFiles(): string[] {
    const dir = join(mkdtempSync(join(tmpdir(), 'swarmloop-fonts-')), 'fonts');
    mkdirSync(dir);
    const files = [join(dir, 'IBM Plex Sans.woff2'), join(dir, 'IBM Plex Mono.ttf')];
    writeFileSync(files[0] ?? '', 'sans bytes');
    writeFileSync(files[1] ?? '', 'mono bytes');
    return files;
  }

  it('copies the fonts of a lease beside its policy, for its own port only, and names them by file name', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const first = await egress.leasePort({ hosts: ['app.example'], run: 'run-1', fonts: fontFiles() });
    const second = await egress.leasePort({ hosts: ['app.example'], run: 'run-2' });
    expect(first.proxy).toBe(`http://${RENDER_PROXY_IP}:3200`);
    expect(second.proxy).toBe(`http://${RENDER_PROXY_IP}:3201`);
    expect(readdirSync(policyDir).sort()).toEqual([
      'port-3200.font-0',
      'port-3200.font-1',
      'port-3200.json',
      'port-3201.json',
    ]);
    expect(readFileSync(join(policyDir, 'port-3200.font-0'), 'utf8')).toBe('sans bytes');
    expect(readFileSync(join(policyDir, 'port-3200.font-1'), 'utf8')).toBe('mono bytes');
    expect(statSync(join(policyDir, 'port-3200.font-0')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(policyDir, 'port-3200.json'), 'utf8'))).toMatchObject({
      fonts: [
        { name: 'IBM Plex Sans.woff2', file: 'port-3200.font-0' },
        { name: 'IBM Plex Mono.ttf', file: 'port-3200.font-1' },
      ],
    });
    expect(JSON.parse(readFileSync(join(policyDir, 'port-3201.json'), 'utf8'))).not.toHaveProperty('fonts');
  });

  it('removes the copies of a lease with its policy and log when it is released', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const lease = await egress.leasePort({ hosts: [], run: 'run-1', fonts: fontFiles() });
    writeFileSync(join(policyDir, 'port-3200.log'), proxyLine(policyDir, 'font'));
    expect(lease.release()).toBe('{"verdict":"font","run":"run-1"}\n');
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('leaves no copy and no policy when a font of a lease cannot be read, and keeps the port free', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const [sans = ''] = fontFiles();
    await expect(
      egress.leasePort({ hosts: [], run: 'run-1', fonts: [sans, join(policyDir, 'missing.woff2')] }),
    ).rejects.toThrow('ENOENT');
    expect(readdirSync(policyDir)).toEqual([]);
    expect((await egress.leasePort({ hosts: [], run: 'run-2' })).proxy).toBe(`http://${RENDER_PROXY_IP}:3200`);
  });

  it('removes the copies an earlier server left when it starts', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    await egress.leasePort({ hosts: [], run: 'r', fonts: fontFiles() });
    const restarted = setup({ image: 'sha256:abc' });
    new Egress({
      docker: restarted.docker,
      policyDir,
      resolveMount: (mount) => Promise.resolve({ ...mount, daemonPath: `/host${mount.hostPath}` }),
      now: () => 1_000,
      uid: 501,
      own: 501,
    });
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('writes a lease without fonts as a policy with no fonts', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    await egress.leasePort({ hosts: ['a.example'], run: 'run-1', fonts: [] });
    expect(JSON.parse(readFileSync(join(policyDir, 'port-3200.json'), 'utf8'))).not.toHaveProperty('fonts');
  });

  /** What the proxy appends to the log of the lease that holds port 3200 now: one line of a request. */
  function proxyLine(policyDir: string, verdict: string, lease = leaseIdOf(policyDir)): string {
    return `${JSON.stringify({ verdict, run: 'run-1', leaseId: lease })}\n`;
  }

  function leaseIdOf(policyDir: string): string {
    return (JSON.parse(readFileSync(join(policyDir, 'port-3200.json'), 'utf8')) as { id: string }).id;
  }

  it('releases a port lease with its log, removes both files and frees the port for the next lease', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const lease = await egress.leasePort({ hosts: ['fonts.example'], run: 'run-1' });
    writeFileSync(join(policyDir, 'port-3200.log'), proxyLine(policyDir, 'refused'));
    expect(lease.release()).toBe('{"verdict":"refused","run":"run-1"}\n');
    expect(readdirSync(policyDir)).toEqual([]);
    const next = await egress.leasePort({ hosts: [], run: 'run-2' });
    expect(next.proxy).toBe(`http://${RENDER_PROXY_IP}:3200`);
  });

  it('keeps a request that ended after its lease was released out of the log of the next lease of that port', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const first = await egress.leasePort({ hosts: [], run: 'run-1' });
    const firstId = leaseIdOf(policyDir);
    first.release();
    writeFileSync(join(policyDir, 'port-3200.log'), proxyLine(policyDir, 'late', firstId));
    const second = await egress.leasePort({ hosts: [], run: 'run-2' });
    appendFileSync(join(policyDir, 'port-3200.log'), proxyLine(policyDir, 'own'));
    expect(second.release()).toBe('{"verdict":"own","run":"run-1"}\n');
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('releases a port lease that has no log as empty text', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const lease = await egress.leasePort({ hosts: [], run: 'run-1' });
    expect(lease.release()).toBe('');
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('makes a lease wait while every port is held, and gives it the port that a release frees', async () => {
    const { egress } = setup({ image: 'sha256:abc' });
    const held = await Promise.all(Array.from({ length: 32 }, () => egress.leasePort({ hosts: [], run: 'r' })));
    expect(held.map((lease) => lease.proxy)).toContain(`http://${RENDER_PROXY_IP}:3231`);
    let resolved: string | null = null;
    const waiting = egress.leasePort({ hosts: [], run: 'r' }).then((lease) => (resolved = lease.proxy));
    await egress.ensure();
    expect(resolved).toBeNull();
    held[5]?.release();
    await waiting;
    expect(resolved).toBe(`http://${RENDER_PROXY_IP}:${3200 + 5}`);
  });

  it('a halt while waiting for a port leaves the queue, so the next release goes to the next caller', async () => {
    jest.useFakeTimers();
    try {
      const { egress } = setup({ image: 'sha256:abc' });
      const held = await Promise.all(Array.from({ length: 32 }, () => egress.leasePort({ hosts: [], run: 'r' })));
      const halt = new AbortController();
      const reason = new Error('halted');
      const waiting = egress.leasePort({ hosts: [], run: 'r' }, halt.signal);
      const { value } = await settleAfterHalt(halt, reason, waiting);
      expect(value).toBe(reason);
      held[5]?.release();
      expect((await egress.leasePort({ hosts: [], run: 'r' })).proxy).toBe(`http://${RENDER_PROXY_IP}:${3200 + 5}`);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a halt during the listening wait leaves, and the shared setup goes on for the caller without a halt', async () => {
    jest.useFakeTimers();
    try {
      const state: State = { image: 'sha256:abc' };
      const { egress, docker, policyDir } = setup(state);
      const answer = docker.getMockImplementation();
      let listens = false;
      docker.mockImplementation((args: string[]) =>
        args[0] === 'logs' && !listens ? Promise.resolve('') : (answer?.(args) ?? Promise.resolve('')),
      );
      const halt = new AbortController();
      const reason = new Error('halted');
      const halted = egress.leasePort({ hosts: [], run: 'run-1' }, halt.signal);
      const other = egress.leasePort({ hosts: [], run: 'run-2' });
      const { value } = await settleAfterHalt(halt, reason, halted);
      expect(value).toBe(reason);
      expect(readdirSync(policyDir)).toEqual([]);
      listens = true;
      await jest.advanceTimersByTimeAsync(1_000);
      expect((await other).proxy).toBe(`http://${RENDER_PROXY_IP}:3200`);
    } finally {
      jest.useRealTimers();
    }
  });

  it('removes the port leases an earlier server left when it starts, and keeps an address policy', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const address = await egress.lease({ hosts: [] });
    await egress.leasePort({ hosts: [], run: 'r' });
    writeFileSync(join(policyDir, 'port-3200.log'), 'x\n');
    const restarted = setup({ image: 'sha256:abc' });
    const second = new Egress({
      docker: restarted.docker,
      policyDir,
      resolveMount: (mount) => Promise.resolve({ ...mount, daemonPath: `/host${mount.hostPath}` }),
      now: () => 1_000,
      uid: 501,
      own: 501,
    });
    expect(readdirSync(policyDir)).toEqual([`${address.ip}.json`]);
    expect((await second.leasePort({ hosts: [], run: 'r' })).proxy).toBe(`http://${RENDER_PROXY_IP}:3200`);
  });

  it('sweeps an expired port lease with its log, and keeps a live one past the idle time', async () => {
    const { egress, policyDir, tick } = setup({ image: 'sha256:abc' });
    await egress.leasePort({ hosts: [], run: 'a' });
    await egress.leasePort({ hosts: [], run: 'b' });
    writeFileSync(join(policyDir, 'port-3201.log'), 'x\n');
    tick(11 * 60_000);
    await egress.lease({ hosts: [] });
    expect(readdirSync(policyDir)).toEqual(
      expect.arrayContaining(['port-3200.json', 'port-3201.json', 'port-3201.log']),
    );
    tick(27 * 60 * 60_000);
    await egress.lease({ hosts: [] });
    expect(readdirSync(policyDir).filter((name) => name.startsWith('port-'))).toEqual([]);
  });

  it('writes the door of a check network with its target and expiry, and release removes it', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const door = await egress.openCdpDoor({ door: '172.30.0.3', target: '198.19.0.4:41000' });
    const file = join(policyDir, 'cdp-172.30.0.3.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      target: '198.19.0.4:41000',
      expiresAt: 1_000 + 26 * 60 * 60_000,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    door.release();
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('replaces the file of a door whose address comes back', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    await egress.openCdpDoor({ door: '172.30.0.3', target: '198.19.0.4:41000' });
    await egress.openCdpDoor({ door: '172.30.0.3', target: '198.19.0.4:42000' });
    const file = join(policyDir, 'cdp-172.30.0.3.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).target).toBe('198.19.0.4:42000');
  });

  it('drops an expired door file and keeps a live one, however old', async () => {
    const { egress, policyDir, tick } = setup({ image: 'sha256:abc' });
    await egress.openCdpDoor({ door: '172.30.0.3', target: 'a:1' });
    tick(11 * 60_000);
    await egress.openCdpDoor({ door: '172.30.0.4', target: 'a:2' });
    expect(readdirSync(policyDir).sort()).toEqual(['cdp-172.30.0.3.json', 'cdp-172.30.0.4.json']);
    tick(26 * 60 * 60_000 - 11 * 60_000 + 1);
    await egress.lease({ hosts: [] });
    expect(readdirSync(policyDir).filter((name) => name.startsWith('cdp-'))).toEqual(['cdp-172.30.0.4.json']);
  });

  it('writes the call door of a network with its target and expiry, and release removes it', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    const door = await egress.openServiceDoor({ door: '172.30.0.3', target: '198.19.0.4:41000' });
    const file = join(policyDir, callDoorFile('172.30.0.3'));
    expect(readdirSync(policyDir)).toEqual([callDoorFile('172.30.0.3')]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      target: '198.19.0.4:41000',
      expiresAt: 1_000 + 26 * 60 * 60_000,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    door.release();
    expect(readdirSync(policyDir)).toEqual([]);
  });

  it('keeps the browser door and the call door of one address side by side', async () => {
    const { egress, policyDir } = setup({ image: 'sha256:abc' });
    await egress.openCdpDoor({ door: '172.30.0.3', target: '198.19.0.4:41000' });
    await egress.openServiceDoor({ door: '172.30.0.3', target: '198.19.0.4:42000' });
    expect(readdirSync(policyDir).sort()).toEqual(['call-172.30.0.3.json', 'cdp-172.30.0.3.json']);
    expect(JSON.parse(readFileSync(join(policyDir, 'cdp-172.30.0.3.json'), 'utf8')).target).toBe('198.19.0.4:41000');
    expect(JSON.parse(readFileSync(join(policyDir, 'call-172.30.0.3.json'), 'utf8')).target).toBe('198.19.0.4:42000');
  });

  it('drops an expired call door file and keeps a live one, however old', async () => {
    const { egress, policyDir, tick } = setup({ image: 'sha256:abc' });
    await egress.openServiceDoor({ door: '172.30.0.3', target: 'a:1' });
    tick(11 * 60_000);
    await egress.openServiceDoor({ door: '172.30.0.4', target: 'a:2' });
    expect(readdirSync(policyDir).sort()).toEqual(['call-172.30.0.3.json', 'call-172.30.0.4.json']);
    tick(26 * 60 * 60_000 - 11 * 60_000 + 1);
    await egress.lease({ hosts: [] });
    expect(readdirSync(policyDir).filter((name) => name.startsWith('call-'))).toEqual(['call-172.30.0.4.json']);
  });

  it('drops a policy that a crashed server left behind once it has expired', async () => {
    const { egress, policyDir, tick } = setup({ image: 'sha256:abc' });
    await egress.ensure();
    writeFileSync(join(policyDir, STALE_POLICY), JSON.stringify({ hosts: [], expires: 500 }));
    // Forces the draw to 198.18.9.9, so the new lease takes the name a stale policy at that address would hold.
    const randomIntMock = Crypto.randomInt as unknown as jest.Mock<number, [number, number]>;
    randomIntMock.mockReturnValueOnce(9).mockReturnValueOnce(9);
    tick(1);
    const lease = await egress.lease({ hosts: ['pypi.org'] });
    expect(lease.ip).toBe('198.18.9.9');
    expect(readdirSync(policyDir)).not.toContain(STALE_POLICY);
  });
});

describe('egress settings', () => {
  it('points every common tool at the proxy and keeps the proxy itself direct', () => {
    const env = Object.fromEntries(egressEnv().map((item) => [item.name, item.value]));
    expect(env.HTTPS_PROXY).toBe(`http://${EGRESS_IP}:3128`);
    expect(env.http_proxy).toBe(`http://${EGRESS_IP}:3128`);
    expect(env.NO_PROXY).toContain(EGRESS_IP);
    expect(env.JAVA_TOOL_OPTIONS).toContain(`-Dhttps.proxyHost=${EGRESS_IP}`);
  });

  it('is on unless it is turned off on purpose', () => {
    expect(egressMode(undefined)).toBe('proxy');
    expect(egressMode('proxy')).toBe('proxy');
    expect(egressMode('typo')).toBe('proxy');
    expect(egressMode('open')).toBe('open');
  });

  it('hands out sandbox addresses only, never the proxy or the gateway', () => {
    expect(isLeaseIp('198.18.5.7')).toBe(true);
    expect(isLeaseIp(EGRESS_IP)).toBe(false);
    expect(isLeaseIp('198.18.0.1')).toBe(false);
    expect(isLeaseIp('10.0.0.1')).toBe(false);
  });
});
