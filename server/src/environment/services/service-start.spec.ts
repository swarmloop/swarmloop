import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { EGRESS_CONTAINER } from '../../sandbox/containers/egress';
import type { ServicePlan, ServiceRunContext } from '../../sandbox/launch/service-args';
import { servicesNetworkName } from '../../sandbox/launch/service-names';
import { ServicesFailed } from './failed';
import { FakeExecChild } from './call/exec.spec-helpers';
import { SERVICE_READY_WAIT_MS, startServices, type ServiceStartDeps } from './service-start';

const network = servicesNetworkName('PROJ-1', 'implement', 1);
const context = (plan: ServicePlan): ServiceRunContext => ({
  network,
  image: `${plan.name}:image`,
  runKey: 'PROJ-1',
  step: 'implement',
  attemptId: 'attempt-1',
  served: { cpuSlice: null, cpuShares: 1024 },
});
const plan = (name: string, extra: Partial<ServicePlan> = {}): ServicePlan => ({
  name,
  source: { image: `${name}:image` },
  environment: {},
  dependsOn: [],
  repoMounts: [],
  namedVolumes: [],
  ready: { kind: 'running' },
  ...extra,
});
const container = (name: string) => `${network}-${name}`;
const running = { Status: 'running', Running: true };

type StateOf = (elapsedMs: number, asked: number) => object;

/** A docker that records its commands and answers `inspect` with the state its service has by then. */
function setup(
  states: Record<string, StateOf>,
  logs: Record<string, string> = {},
  portOpen: (asked: number) => boolean = () => true,
) {
  const clock = new FakeClock();
  const begun = clock.now();
  const events: string[] = [];
  const asked: Record<string, number> = {};
  const probes: string[][] = [];
  const docker = jest.fn((args: string[]) => {
    const name = args.at(-1) ?? '';
    if (args[0] === 'create') {
      events.push(`create ${args[args.indexOf('--name') + 1]}`);
    } else if (args[0] === 'start') {
      events.push(`start ${name}`);
    } else if (args[0] === 'inspect') {
      const service = name.slice(network.length + 1);
      asked[service] = (asked[service] ?? 0) + 1;
      return Promise.resolve(JSON.stringify(states[service]?.(clock.now() - begun, asked[service]) ?? running));
    } else if (args[0] === 'exec') {
      probes.push(args);
      return portOpen(probes.length) ? Promise.resolve('') : Promise.reject(new Error('connection refused'));
    }
    return Promise.resolve('');
  });
  const spawnDocker = (args: string[]): ReturnType<ServiceStartDeps['spawnDocker']> => {
    const child = new FakeExecChild();
    void Promise.resolve().then(() => child.finish({ stdout: logs[args[1] ?? ''] ?? '', code: 0 }));
    return child as unknown as ReturnType<ServiceStartDeps['spawnDocker']>;
  };
  const folder = mkdtempSync(join(tmpdir(), 'service-start-'));
  const deps: ServiceStartDeps = {
    logFile: (service) => join(folder, `${service}-log.txt`),
    docker,
    spawnDocker,
    addressOf: (name) => Promise.resolve(`10.0.0.${name.length}`),
    clock,
    pause: (ms) => {
      clock.advance(ms);
      return Promise.resolve();
    },
    copyIn: (_plan, name) => {
      events.push(`copy ${name}`);
      return Promise.resolve();
    },
  };
  return { deps, events, probes, folder, elapsed: () => clock.now() - begun };
}

describe('startServices', () => {
  it('creates, copies in and starts each service in depends_on order, each after the one it depends on is ready', async () => {
    const { deps, events } = setup({});
    const db = plan('db');
    const app = plan('app', { dependsOn: [{ service: 'db', condition: 'service_started' }] });
    const worker = plan('worker', { dependsOn: [{ service: 'app', condition: 'service_started' }] });
    await startServices(deps, [worker, app, db], context);
    expect(events).toEqual([
      `create ${container('db')}`,
      `copy ${container('db')}`,
      `start ${container('db')}`,
      `create ${container('app')}`,
      `copy ${container('app')}`,
      `start ${container('app')}`,
      `create ${container('worker')}`,
      `copy ${container('worker')}`,
      `start ${container('worker')}`,
    ]);
  });

  it('keeps the order of the plans where nothing depends on anything', async () => {
    const { deps, events } = setup({});
    await startServices(deps, [plan('b'), plan('a')], context);
    expect(events.filter((event) => event.startsWith('start'))).toEqual([
      `start ${container('b')}`,
      `start ${container('a')}`,
    ]);
  });

  it('waits for a healthy service until its health is healthy, probing every 3 s', async () => {
    const { deps, elapsed } = setup({
      db: (_ms, asked) => ({ ...running, Health: { Status: asked < 3 ? 'starting' : 'healthy' } }),
    });
    await startServices(deps, [plan('db', { ready: { kind: 'healthy' } })], context);
    expect(elapsed()).toBe(6_000);
  });

  it('waits for a service with a port until a TCP connect to its address succeeds from the egress proxy container', async () => {
    const { deps, probes, elapsed } = setup({}, {}, (asked) => asked >= 3);
    await startServices(deps, [plan('app', { ready: { kind: 'port', port: 8080 } })], context);
    expect(elapsed()).toBe(6_000);
    const [probe] = probes;
    expect(probe?.slice(0, 3)).toEqual(['exec', EGRESS_CONTAINER, 'node']);
    expect(probe?.slice(-2)).toEqual([`10.0.0.${container('app').length}`, '8080']);
    expect(probe?.[4]).toContain('net');
  });

  it('counts a service with no port ready while it runs, and not before it runs', async () => {
    const { deps, elapsed } = setup({
      worker: (_ms, asked) => (asked < 2 ? { Status: 'created', Running: false } : running),
    });
    await startServices(deps, [plan('worker')], context);
    expect(elapsed()).toBe(3_000);
  });

  it('waits for a dependency that must complete until it has exited 0, then starts the dependent', async () => {
    const { deps, events } = setup({
      migrate: (_ms, asked) => (asked < 3 ? running : { Status: 'exited', Running: false, ExitCode: 0 }),
    });
    const migrate = plan('migrate');
    const app = plan('app', { dependsOn: [{ service: 'migrate', condition: 'service_completed_successfully' }] });
    await startServices(deps, [app, migrate], context);
    expect(events.indexOf(`start ${container('app')}`)).toBeGreaterThan(
      events.indexOf(`start ${container('migrate')}`),
    );
  });

  it('fails a dependency that must complete when it exits with another code, with its log', async () => {
    const { deps, events } = setup(
      { migrate: () => ({ Status: 'exited', Running: false, ExitCode: 1 }) },
      { [container('migrate')]: 'relation "users" already exists' },
    );
    const app = plan('app', { dependsOn: [{ service: 'migrate', condition: 'service_completed_successfully' }] });
    const error: unknown = await startServices(deps, [plan('migrate'), app], context).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ServicesFailed);
    expect((error as Error).message).toBe(
      'service migrate did not start: it exited with code 1\nthe end of its log:\nrelation "users" already exists',
    );
    expect(events).not.toContain(`create ${container('app')}`);
  });

  it('names the service on its own failure, and on a failure raised inside its start', async () => {
    const { deps } = setup(
      { app: () => ({ Status: 'exited', Running: false, ExitCode: 137 }) },
      { [container('app')]: 'killed' },
    );
    const exited: unknown = await startServices(deps, [plan('app')], context).catch((caught: unknown) => caught);
    expect((exited as ServicesFailed).service).toBe('app');
    deps.copyIn = () => Promise.reject(new ServicesFailed('copying secrets/db.txt failed'));
    const copied: unknown = await startServices(deps, [plan('app')], context).catch((caught: unknown) => caught);
    expect((copied as ServicesFailed).service).toBe('app');
    expect((copied as Error).message).toBe('copying secrets/db.txt failed');
  });

  it('fails at once a service that exited before it was ready, with its exit code and log', async () => {
    const { deps, elapsed } = setup(
      { app: () => ({ Status: 'exited', Running: false, ExitCode: 137 }) },
      { [container('app')]: 'killed' },
    );
    await expect(startServices(deps, [plan('app')], context)).rejects.toThrow(
      'service app did not start: it exited with code 137\nthe end of its log:\nkilled',
    );
    expect(elapsed()).toBe(0);
  });

  it('fails at once a service that is unhealthy, with its log', async () => {
    const { deps } = setup(
      { db: () => ({ ...running, Health: { Status: 'unhealthy' } }) },
      { [container('db')]: 'FATAL: password authentication failed' },
    );
    await expect(startServices(deps, [plan('db', { ready: { kind: 'healthy' } })], context)).rejects.toThrow(
      'service db did not start: it is unhealthy\nthe end of its log:\nFATAL: password authentication failed',
    );
  });

  it('stops a `docker logs` that does not end in time and still fails the service, saying the log is cut', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const { deps } = setup({ app: () => ({ Status: 'exited', ExitCode: 1 }) });
      const hung = new FakeExecChild();
      deps.spawnDocker = () => hung as unknown as ReturnType<ServiceStartDeps['spawnDocker']>;
      const failed = startServices(deps, [plan('app')], context).catch((caught: unknown) => caught);
      await new Promise((resolve) => setImmediate(resolve));
      jest.advanceTimersByTime(15_000);
      expect(((await failed) as Error).message).toContain('(the log is cut: docker did not end within 15 s)');
      expect(hung.signals).toEqual(['SIGTERM']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the whole log of a failed service in a run log file and says how much of it is left out', async () => {
    const whole = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
    const { deps, folder } = setup({ app: () => ({ Status: 'exited', ExitCode: 1 }) }, { [container('app')]: whole });
    const message = ((await startServices(deps, [plan('app')], context).catch((caught: unknown) => caught)) as Error)
      .message;
    expect(message).toContain('… 240 earlier lines not shown; the whole output: /work/logs/app-log.txt\nline 240');
    expect(message.endsWith('line 299')).toBe(true);
    expect(readFileSync(join(folder, 'app-log.txt'), 'utf8')).toBe(`${whole}\n`);
  });

  it('says so when a log is empty', async () => {
    const { deps } = setup({ app: () => ({ Status: 'exited', ExitCode: 1 }) });
    await expect(startServices(deps, [plan('app')], context)).rejects.toThrow('(its log is empty)');
  });

  it('fails a service whose port does not answer only after 300 s, naming the port and its log', async () => {
    const { deps, elapsed } = setup({}, { [container('app')]: 'listening on 9090' }, () => false);
    const error: unknown = await startServices(
      deps,
      [plan('app', { ready: { kind: 'port', port: 8080 } })],
      context,
    ).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(
      'service app did not answer on port 8080 within 300 s\nthe end of its log:\nlistening on 9090',
    );
    expect(elapsed()).toBeGreaterThanOrEqual(SERVICE_READY_WAIT_MS);
  });

  it('is ready when it answers just before the limit, and fails a healthy service that is not healthy at the limit', async () => {
    const late = setup({ db: (ms) => ({ ...running, Health: { Status: ms < 297_000 ? 'starting' : 'healthy' } }) });
    await expect(
      startServices(late.deps, [plan('db', { ready: { kind: 'healthy' } })], context),
    ).resolves.toBeUndefined();
    const never = setup({ db: () => ({ ...running, Health: { Status: 'starting' } }) });
    await expect(startServices(never.deps, [plan('db', { ready: { kind: 'healthy' } })], context)).rejects.toThrow(
      'service db did not start within 300 s',
    );
  });

  it('fails a service that docker cannot create, with the reason', async () => {
    const { deps } = setup({});
    deps.docker = (args) =>
      args[0] === 'create' ? Promise.reject(new Error('no such image: db:image')) : Promise.resolve('');
    await expect(startServices(deps, [plan('db')], context)).rejects.toThrow(
      'service db did not start:\nno such image: db:image',
    );
  });

  it('fails a service whose state docker cannot read, as one that did not start', async () => {
    const { deps } = setup({});
    const docker = deps.docker;
    deps.docker = (args) => (args[0] === 'inspect' ? Promise.reject(new Error('No such container')) : docker(args));
    await expect(startServices(deps, [plan('db')], context)).rejects.toThrow(
      'service db did not start:\nNo such container',
    );
  });

  it('fails a service that depends on one the plans do not include, and one that depends on itself in a circle', async () => {
    const { deps } = setup({});
    const lonely = plan('app', { dependsOn: [{ service: 'db', condition: 'service_started' }] });
    await expect(startServices(deps, [lonely], context)).rejects.toThrow(
      'depends on db, which the services do not include',
    );
    const a = plan('a', { dependsOn: [{ service: 'b', condition: 'service_started' }] });
    const b = plan('b', { dependsOn: [{ service: 'a', condition: 'service_started' }] });
    await expect(startServices(deps, [a, b], context)).rejects.toThrow('runs in a circle: a -> b -> a');
  });
});
