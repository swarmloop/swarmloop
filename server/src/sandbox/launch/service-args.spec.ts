import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { STEADY_NOW, STEADY_SEED, STEADY_TIMEZONE } from '../render/steady-page';
import { PROJECT_PIDS } from './launch';
import { serviceRunArgs } from './service-args';
import type { ServiceLaunchSpec, ServiceRunContext } from './service-args';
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
const db: ServiceLaunchSpec = { name: 'db', env: { POSTGRES_DB: 'app' }, command: ['-c', 'fsync=off'] };
const legacy: ServiceLaunchSpec = { name: 'legacy', code: '/var/www/html', clock: true };

function value(args: string[], flag: string): string | undefined {
  return args[args.indexOf(flag) + 1];
}

function values(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ''] : []));
}

describe('serviceRunArgs', () => {
  it('starts a detached container named and aliased by its service, with the run labels and the services label', () => {
    const args = serviceRunArgs(db, context);
    expect(args.slice(0, 2)).toEqual(['run', '-d']);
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
    expect(values(serviceRunArgs(db, context), '--network')).toEqual([network]);
  });

  it('caps its processes and memory and takes the cores and the weight of what it serves', () => {
    const args = serviceRunArgs(db, context);
    expect(value(args, '--pids-limit')).toBe(PROJECT_PIDS);
    expect(value(args, '--memory')).toBe('2000000000b');
    expect(value(args, '--cpu-shares')).toBe('1024');
    expect(value(args, '--cpuset-cpus')).toBe('2-4');
  });

  it('leaves out the cores and the memory when what it serves has none', () => {
    const served = { cpuSlice: null, cpuShares: 256 };
    const args = serviceRunArgs(db, { ...context, served });
    expect(args).not.toContain('--cpuset-cpus');
    expect(args).not.toContain('--memory');
    expect(value(args, '--cpu-shares')).toBe('256');
  });

  it('gives the steady env and the env of its config', () => {
    const env = values(serviceRunArgs(db, context), '--env');
    expect(env).toEqual([
      `SWARMLOOP_SEED=${STEADY_SEED}`,
      `SWARMLOOP_NOW=${STEADY_NOW}`,
      `TZ=${STEADY_TIMEZONE}`,
      'POSTGRES_DB=app',
    ]);
  });

  it('ends with the image and then its command', () => {
    expect(serviceRunArgs(db, context).slice(-3)).toEqual(['postgres:16', '-c', 'fsync=off']);
    expect(serviceRunArgs({ name: 'cache' }, context).slice(-1)).toEqual(['postgres:16']);
  });

  it('mounts no volume for a service with no code and no clock, and gives it no clock env', () => {
    const args = serviceRunArgs(db, context);
    expect(args).not.toContain('--mount');
    expect(args.join(' ')).not.toMatch(/FAKETIME|faketime|LD_PRELOAD/);
  });

  it('mounts the throwaway copy at its code path, writable', () => {
    const args = serviceRunArgs({ name: 'legacy', code: '/var/www/html' }, context);
    expect(values(args, '--mount')).toEqual([
      `type=volume,src=${network}-code-legacy,dst=/var/www/html,readonly=false`,
    ]);
  });

  it('gives a clock service the clock file, libfaketime and both volumes read-only', () => {
    const args = serviceRunArgs(legacy, context);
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
      expect(() => serviceRunArgs({ name: 'legacy', code }, context)).toThrow('sandbox mount is not allowed');
    },
  );

  describe('never adds', () => {
    const args = serviceRunArgs({ ...legacy, env: { A: 'b' }, command: ['serve'] }, context);

    it.each([
      '--user',
      '--entrypoint',
      '--read-only',
      '--cap-add',
      '--cap-drop',
      '--privileged',
      '--security-opt',
      '--dns',
      '--ip',
    ])('%s', (flag) => {
      expect(args).not.toContain(flag);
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
});
