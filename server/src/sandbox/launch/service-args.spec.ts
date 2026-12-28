import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { STEADY_NOW, STEADY_SEED, STEADY_TIMEZONE } from '../render/steady-page';
import { PROJECT_PIDS } from './launch';
import { serviceCreateArgs, serviceRunArgs } from './service-args';
import type { ServicePlan, ServiceRunContext } from './service-args';
import { servicesNetworkName } from './service-names';

const network = servicesNetworkName('PROJ-1', 'implement', 1);
const context: ServiceRunContext = {
  network,
  image: 'postgres:16',
  runKey: 'PROJ-1',
  step: 'implement',
  attemptId: 'attempt-1',
  faketimeVolume: 'swarmloop-faketime-0123456789ab',
  served: { cpuSlice: { cores: [2, 3, 4] }, cpuShares: 1024, memoryCapBytes: 2_000_000_000 },
};
const bare: Pick<ServicePlan, 'environment' | 'dependsOn' | 'repoMounts' | 'namedVolumes'> = {
  environment: {},
  dependsOn: [],
  repoMounts: [],
  namedVolumes: [],
};
const db: ServicePlan = {
  ...bare,
  name: 'db',
  source: { image: 'postgres:16' },
  environment: { POSTGRES_DB: 'app' },
  command: ['-c', 'fsync=off'],
  ready: { kind: 'healthy' },
  healthcheck: { test: ['CMD-SHELL', 'pg_isready -U app'], interval: '5s', timeout: '3s', retries: 10 },
  namedVolumes: [{ name: 'pgdata', target: '/var/lib/postgresql/data', readonly: false }],
};
const legacy: ServicePlan = {
  ...bare,
  name: 'legacy',
  source: { build: { context: { path: '.' }, dockerfile: 'Dockerfile' } },
  ready: { kind: 'running' },
  code: '/var/www/html',
  clock: true,
};
const cache: ServicePlan = { ...bare, name: 'cache', source: { image: 'redis:7' }, ready: { kind: 'running' } };

function value(args: string[], flag: string): string | undefined {
  return args[args.indexOf(flag) + 1];
}

function values(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ''] : []));
}

describe.each<[string, typeof serviceRunArgs, string[]]>([
  ['serviceRunArgs', serviceRunArgs, ['run', '-d']],
  ['serviceCreateArgs', serviceCreateArgs, ['create']],
])('%s', (_name, build, verb) => {
  it('starts a container named and aliased by its service, with the run labels and the services label', () => {
    const args = build(db, context);
    expect(args.slice(0, verb.length)).toEqual(verb);
    expect(value(args, '--name')).toBe(`${network}-db`);
    expect(value(args, '--network-alias')).toBe('db');
    expect(values(args, '--label')).toEqual([
      'swarmloop.run=PROJ-1',
      'swarmloop.step=implement',
      'swarmloop.attempt=attempt-1',
      `swarmloop.services=${network}`,
    ]);
  });

  it('joins the one network of its step or check and no other', () => {
    expect(values(build(db, context), '--network')).toEqual([network]);
  });

  it('caps its processes and memory and takes the cores and the weight of what it serves', () => {
    const args = build(db, context);
    expect(value(args, '--pids-limit')).toBe(PROJECT_PIDS);
    expect(value(args, '--memory')).toBe('2000000000b');
    expect(value(args, '--cpu-shares')).toBe('1024');
    expect(value(args, '--cpuset-cpus')).toBe('2-4');
  });

  it('leaves out the cores and the memory when what it serves has none', () => {
    const served = { cpuSlice: null, cpuShares: 256 };
    const args = build(db, { ...context, served });
    expect(args).not.toContain('--cpuset-cpus');
    expect(args).not.toContain('--memory');
    expect(value(args, '--cpu-shares')).toBe('256');
  });

  it('gives the steady env and the env of its config', () => {
    const env = values(build(db, context), '--env');
    expect(env).toEqual([
      `SWARMLOOP_SEED=${STEADY_SEED}`,
      `SWARMLOOP_NOW=${STEADY_NOW}`,
      `TZ=${STEADY_TIMEZONE}`,
      'POSTGRES_DB=app',
    ]);
  });

  it('ends with the image and then its command', () => {
    expect(build(db, context).slice(-3)).toEqual(['postgres:16', '-c', 'fsync=off']);
    expect(build(cache, context).slice(-1)).toEqual(['postgres:16']);
  });

  it('mounts no volume for a service with no code and no clock, and gives it no clock env', () => {
    const args = build(cache, context);
    expect(args).not.toContain('--mount');
    expect(args.join(' ')).not.toMatch(/FAKETIME|faketime|LD_PRELOAD/);
  });

  it('adds --user and --workdir only when compose sets them', () => {
    const plain = build(cache, context);
    expect(plain).not.toContain('--user');
    expect(plain).not.toContain('--workdir');
    const set = build({ ...cache, user: 'www-data', workingDir: '/var/www' }, context);
    expect(value(set, '--user')).toBe('www-data');
    expect(value(set, '--workdir')).toBe('/var/www');
  });

  it('puts the first element of the entrypoint in --entrypoint and the rest before the command', () => {
    const args = build({ ...cache, entrypoint: ['docker-php-entrypoint', 'php-fpm'], command: ['-F'] }, context);
    expect(value(args, '--entrypoint')).toBe('docker-php-entrypoint');
    expect(args.slice(-3)).toEqual(['postgres:16', 'php-fpm', '-F']);
    expect(build({ ...cache, entrypoint: [] }, context)).toEqual(expect.arrayContaining(['--entrypoint', '']));
  });

  it('passes the healthcheck as --health flags, with a shell string for CMD-SHELL', () => {
    const args = build(db, context);
    expect(value(args, '--health-cmd')).toBe('pg_isready -U app');
    expect(value(args, '--health-interval')).toBe('5s');
    expect(value(args, '--health-timeout')).toBe('3s');
    expect(value(args, '--health-retries')).toBe('10');
    expect(args).not.toContain('--health-start-period');
    expect(args).not.toContain('--health-start-interval');
  });

  it('quotes the arguments of a CMD healthcheck and passes the start timings', () => {
    const healthcheck = {
      test: ['CMD', 'curl', '-f', 'http://localhost/a b'],
      startPeriod: '10s',
      startInterval: '1s',
    };
    const args = build({ ...cache, healthcheck }, context);
    expect(value(args, '--health-cmd')).toBe("curl -f 'http://localhost/a b'");
    expect(value(args, '--health-start-period')).toBe('10s');
    expect(value(args, '--health-start-interval')).toBe('1s');
  });

  it('gives each new key its docker flag: tmpfs once per entry, shm size, init, ulimits, platform and hostname', () => {
    const plan: ServicePlan = {
      ...cache,
      tmpfs: ['/run', '/tmp:size=1m'],
      shmSize: '64m',
      init: true,
      ulimits: [
        { name: 'nofile', soft: 1024, hard: 2048 },
        { name: 'core', soft: 0, hard: 0 },
      ],
      platform: 'linux/arm64',
      hostname: 'api',
    };
    const args = build(plan, context);
    expect(values(args, '--tmpfs')).toEqual(['/run', '/tmp:size=1m']);
    expect(value(args, '--shm-size')).toBe('64m');
    expect(args).toContain('--init');
    expect(values(args, '--ulimit')).toEqual(['nofile=1024:2048', 'core=0:0']);
    expect(value(args, '--platform')).toBe('linux/arm64');
    expect(value(args, '--hostname')).toBe('api');
  });

  it('adds none of the new flags for a plan that sets none', () => {
    const args = build(cache, context);
    for (const flag of ['--tmpfs', '--shm-size', '--init', '--ulimit', '--platform', '--hostname']) {
      expect(args).not.toContain(flag);
    }
  });

  it('adds --no-healthcheck when compose disables the healthcheck', () => {
    const args = build({ ...cache, healthcheck: { disabled: true } }, context);
    expect(args).toContain('--no-healthcheck');
    expect(args).not.toContain('--health-cmd');
  });

  it('mounts the repository-path and named volumes at their targets with their access', () => {
    const plan: ServicePlan = {
      ...db,
      repoMounts: [
        { path: 'conf/app.ini', target: '/etc/app.ini', readonly: true },
        { path: 'data', target: '/srv/data', readonly: false },
      ],
    };
    expect(values(build(plan, context), '--mount')).toEqual([
      `type=volume,src=${network}-repo-db-0,dst=/etc/app.ini,readonly=true`,
      `type=volume,src=${network}-repo-db-1,dst=/srv/data,readonly=false`,
      `type=volume,src=${network}-volume-pgdata,dst=/var/lib/postgresql/data,readonly=false`,
    ]);
  });

  it('mounts the throwaway copy at its code path, writable', () => {
    const args = build({ ...legacy, clock: false }, context);
    expect(values(args, '--mount')).toEqual([
      `type=volume,src=${network}-code-legacy,dst=/var/www/html,readonly=false`,
    ]);
  });

  it('gives a clock service the clock file, libfaketime and both volumes read-only', () => {
    const args = build(legacy, context);
    expect(values(args, '--env').slice(-4)).toEqual([
      'FAKETIME_TIMESTAMP_FILE=/swarmloop/clock/now',
      'FAKETIME_NO_CACHE=1',
      'FAKETIME_DONT_FAKE_MONOTONIC=1',
      'LD_PRELOAD=/swarmloop/faketime/libfaketime.so.1',
    ]);
    expect(values(args, '--mount')).toEqual([
      `type=volume,src=${network}-code-legacy,dst=/var/www/html,readonly=false`,
      `type=volume,src=${network}-clock,dst=/swarmloop/clock,readonly=true`,
      'type=volume,src=swarmloop-faketime-0123456789ab,dst=/swarmloop/faketime,readonly=true',
    ]);
  });

  it.each(['/srv,type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock', '/srv"x', '/srv\nx', '/srv=x'])(
    'refuses the code path %j, which could add a field to the mount',
    (code) => {
      expect(() => build({ ...legacy, code }, context)).toThrow('sandbox mount is not allowed');
    },
  );

  describe('never adds', () => {
    const args = build({ ...legacy, environment: { A: 'b' }, command: ['serve'] }, context);

    it.each(['--read-only', '--cap-add', '--cap-drop', '--privileged', '--security-opt', '--dns', '--ip'])(
      '%s',
      (flag) => {
        expect(args).not.toContain(flag);
      },
    );

    it('--user, --workdir, --entrypoint or a health flag for a plan that sets none', () => {
      const plain = build(cache, context);
      for (const flag of ['--user', '--workdir', '--entrypoint', '--health-cmd', '--no-healthcheck']) {
        expect(plain).not.toContain(flag);
      }
    });

    it('a bind mount of a host path or the Docker socket', () => {
      const text = args.join(' ');
      expect(text).not.toContain('type=bind');
      expect(text).not.toContain('docker.sock');
      expect(values(args, '--mount').every((mount) => mount.startsWith('type=volume,'))).toBe(true);
    });

    it('a proxy variable', () => {
      const names = values(args, '--env').map((item) => item.split('=')[0]);
      expect(names.filter((name) => /proxy/i.test(name ?? ''))).toEqual([]);
      expect(names).not.toContain('NODE_USE_ENV_PROXY');
    });

    it('a model or credential variable', () => {
      const credentials = RUNTIME_NAMES.flatMap((name) => runtimeFor(name).credentialNames);
      const names = values(args, '--env').map((item) => item.split('=')[0] ?? '');
      expect(credentials.filter((name) => names.includes(name))).toEqual([]);
    });
  });

  it('is the run form with only its verb replaced', () => {
    const same = (plan: ServicePlan) => [...serviceCreateArgs(plan, context)];
    for (const plan of [db, legacy, cache]) {
      expect(build(plan, context).slice(verb.length)).toEqual(same(plan).slice(1));
    }
  });
});
