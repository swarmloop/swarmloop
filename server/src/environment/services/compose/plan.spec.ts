import { serviceCreateArgs, serviceRunArgs } from '../../../sandbox/launch/service-args';
import type { ServiceRunContext } from '../../../sandbox/launch/service-args';
import { servicesNetworkName } from '../../../sandbox/launch/service-names';
import { planServices } from './plan';
import type { ComposeProject, ComposeService } from './plan';
import { ServicesFailed } from '../failed';

const commit = 'b'.repeat(40);

/** A project of one service, as compose 5.8.1 prints it: absolute /work paths, depends_on maps, port objects. */
function one(service: ComposeService, extra: Partial<ComposeProject> = {}): ComposeProject {
  return { services: { svc: service }, ...extra };
}

function planOf(service: ComposeService, extra: Partial<ComposeProject> = {}, use = {}) {
  const [plan] = planServices(one(service, extra), { svc: use });
  if (!plan) {
    throw new Error('no plan');
  }
  return plan;
}

/** A recorded nginx + php-fpm + PostgreSQL project, as `docker-compose config --format json nginx legacy` prints it. */
const LEGACY: ComposeProject = {
  services: {
    db: {
      image: 'postgres:16',
      environment: { POSTGRES_DB: 'app', POSTGRES_PASSWORD: 'secret', EMPTY: null },
      healthcheck: { test: ['CMD-SHELL', 'pg_isready -U app'], interval: '5s', timeout: '3s', retries: 10 },
      volumes: [{ type: 'volume', source: 'pgdata', target: '/var/lib/postgresql/data' }],
      secrets: [{ source: 'dbpass' }],
    },
    legacy: {
      build: { context: '/work/legacy', dockerfile: 'docker/Dockerfile' },
      entrypoint: ['docker-php-entrypoint', 'php-fpm'],
      user: 'www-data',
      working_dir: '/var/www',
      depends_on: { db: { condition: 'service_healthy' } },
      volumes: [
        { type: 'bind', source: '/work/legacy/conf/php.ini', target: '/usr/local/etc/php/php.ini', read_only: true },
      ],
      expose: ['9000'],
    },
    nginx: {
      image: 'nginx:1.27',
      depends_on: { legacy: { condition: 'service_started' }, db: { condition: 'service_healthy' } },
      ports: [{ target: 80, published: '8080', protocol: 'tcp' }],
      networks: { default: null },
      restart: 'always',
    } as ComposeService,
  },
  secrets: { dbpass: { file: '/work/secrets/db.txt' } },
};

describe('planServices', () => {
  describe('what it takes', () => {
    it('takes an image', () => {
      expect(planOf({ image: 'redis:7' }).source).toEqual({ image: 'redis:7' });
    });

    it('takes a build as repository paths, with the Dockerfile joined to the context', () => {
      expect(planOf({ build: { context: '/work/legacy', dockerfile: 'docker/Dockerfile' } }).source).toEqual({
        build: { context: { path: 'legacy' }, dockerfile: 'legacy/docker/Dockerfile' },
      });
      expect(planOf({ build: { context: '/work' } }).source).toEqual({
        build: { context: { path: '.' }, dockerfile: 'Dockerfile' },
      });
    });

    it('keeps the main context of the repository that holds the file, and names the repository and commit of use', () => {
      const plan = planOf({ build: { context: '/work/x', dockerfile: 'D' } }, {}, { repository: 'legacy', commit });
      expect(plan.source).toEqual({
        build: { context: { path: 'x' }, dockerfile: 'x/D', repository: 'legacy', commit },
      });
    });

    it('takes the args, target and named contexts of a build: a path, a git address and a docker image', () => {
      const address = `https://example.com/lib.git#${'c'.repeat(40)}:sub`;
      const plan = planOf({
        build: {
          context: '/work/x',
          args: { A: '1', EMPTY: null },
          target: 'prod',
          additional_contexts: { shared: '/work/shared', lib: address, base: 'docker-image://node:22' },
        },
      });
      expect(plan.source).toEqual({
        build: {
          context: { path: 'x' },
          dockerfile: 'x/Dockerfile',
          args: { A: '1' },
          target: 'prod',
          contexts: { shared: { path: 'shared' }, lib: { address }, base: { image: 'node:22' } },
        },
      });
    });

    it('takes a git address as the main context, with the Dockerfile name inside it', () => {
      const address = `git@example.com:team/app.git#${commit}`;
      expect(planOf({ build: { context: address, dockerfile: 'docker/D' } }).source).toEqual({
        build: { context: { address }, dockerfile: 'docker/D' },
      });
    });

    it('drops the additional_contexts entry of the pinned repository, which may point outside, and keeps the others', () => {
      const plan = planOf(
        { build: { context: '/work/x', additional_contexts: { legacy: '../legacy', shared: '/work/shared' } } },
        {},
        { repository: 'legacy', commit },
      );
      expect(plan.source).toEqual({
        build: {
          context: { path: 'x' },
          dockerfile: 'x/Dockerfile',
          contexts: { shared: { path: 'shared' } },
          repository: 'legacy',
          commit,
        },
      });
    });

    it('takes environment, leaving out the keys with no value', () => {
      expect(planOf({ image: 'x', environment: { A: '1', B: null } }).environment).toEqual({ A: '1' });
    });

    it('takes command, entrypoint, user and working_dir', () => {
      const plan = planOf({
        image: 'x',
        command: ['serve', '--fast'],
        entrypoint: ['tini', '--'],
        user: '1000:1000',
        working_dir: '/srv',
      });
      expect(plan).toMatchObject({
        command: ['serve', '--fast'],
        entrypoint: ['tini', '--'],
        user: '1000:1000',
        workingDir: '/srv',
      });
    });

    it('takes the order from depends_on, with its condition', () => {
      const plan = planOf({
        image: 'x',
        depends_on: {
          db: { condition: 'service_healthy' },
          job: { condition: 'service_completed_successfully' },
          q: {},
        },
      });
      expect(plan.dependsOn).toEqual([
        { service: 'db', condition: 'service_healthy' },
        { service: 'job', condition: 'service_completed_successfully' },
        { service: 'q', condition: 'service_started' },
      ]);
    });

    it('takes the healthcheck and is ready when it is healthy, whatever ports there are', () => {
      const plan = planOf({
        image: 'x',
        healthcheck: {
          test: ['CMD', 'true'],
          interval: '1s',
          start_period: '2s',
          start_interval: '3s',
          timeout: '4s',
          retries: 5,
        },
        ports: [{ target: 80 }],
      });
      expect(plan.healthcheck).toEqual({
        test: ['CMD', 'true'],
        interval: '1s',
        timeout: '4s',
        retries: 5,
        startPeriod: '2s',
        startInterval: '3s',
      });
      expect(plan.ready).toEqual({ kind: 'healthy' });
    });

    it.each([
      ['disable: true', { disable: true }],
      ['test NONE', { test: ['NONE'] }],
    ])('takes a disabled healthcheck (%s) and falls back to the port', (_label, healthcheck) => {
      const plan = planOf({ image: 'x', healthcheck, ports: [{ target: 8080 }] });
      expect(plan.healthcheck).toEqual({ disabled: true });
      expect(plan.ready).toEqual({ kind: 'port', port: 8080 });
    });

    it('is ready when the first container port answers: the first tcp port, else the first exposed one', () => {
      expect(
        planOf({
          image: 'x',
          ports: [{ target: 53, protocol: 'udp' }, { target: 80, protocol: 'tcp' }, { target: 81 }],
        }).ready,
      ).toEqual({ kind: 'port', port: 80 });
      expect(planOf({ image: 'x', expose: ['9000', 9001] }).ready).toEqual({ kind: 'port', port: 9000 });
      expect(planOf({ image: 'x', expose: ['53/udp', '9000/tcp'] }).ready).toEqual({ kind: 'port', port: 9000 });
    });

    it('is ready when it runs and has not exited, with neither a healthcheck nor a port', () => {
      expect(planOf({ image: 'x' }).ready).toEqual({ kind: 'running' });
    });

    it('takes a bind mount of a path inside /work as a repository mount, by repository path and target', () => {
      const plan = planOf({
        image: 'x',
        volumes: [
          { type: 'bind', source: '/work/conf/app.ini', target: '/etc/app.ini', read_only: true },
          { type: 'bind', source: '/work', target: '/srv' },
        ],
      });
      expect(plan.repoMounts).toEqual([
        { path: 'conf/app.ini', target: '/etc/app.ini', readonly: true },
        { path: '.', target: '/srv', readonly: false },
      ]);
    });

    it('takes each named volume by its name and target', () => {
      const plan = planOf({
        image: 'x',
        volumes: [{ type: 'volume', source: 'pgdata', target: '/data', read_only: true }],
      });
      expect(plan.namedVolumes).toEqual([{ name: 'pgdata', target: '/data', readonly: true }]);
    });

    it('keeps the anonymous volumes of two services apart', () => {
      const project: ComposeProject = {
        services: {
          a: { image: 'x', volumes: [{ type: 'volume', target: '/data' }] },
          b: { image: 'x', volumes: [{ type: 'volume', target: '/data' }] },
        },
      };
      const names = planServices(project, { a: {}, b: {} }).flatMap((plan) => plan.namedVolumes.map((v) => v.name));
      expect(names).toEqual(['anon-a-0', 'anon-b-0']);
    });

    it('takes a secret and a config inside the repository as read-only mounts at their targets', () => {
      const project = one(
        {
          image: 'x',
          secrets: ['plain', { source: 'moved', target: 'renamed' }, { source: 'abs', target: '/etc/abs' }],
          configs: [{ source: 'app' }],
        },
        {
          secrets: { plain: { file: '/work/s/plain' }, moved: { file: '/work/s/moved' }, abs: { file: '/work/s/abs' } },
          configs: { app: { file: '/work/conf/app.toml' } },
        },
      );
      const [plan] = planServices(project, { svc: {} });
      expect(plan?.repoMounts).toEqual([
        { path: 's/plain', target: '/run/secrets/plain', readonly: true },
        { path: 's/moved', target: '/run/secrets/renamed', readonly: true },
        { path: 's/abs', target: '/etc/abs', readonly: true },
        { path: 'conf/app.toml', target: '/app', readonly: true },
      ]);
    });

    it('takes code and clock from use, and nothing else', () => {
      expect(planOf({ image: 'x' }, {}, { code: '/var/www', clock: true })).toMatchObject({
        code: '/var/www',
        clock: true,
      });
      expect(planOf({ image: 'x' })).not.toHaveProperty('code');
      expect(planOf({ image: 'x' })).not.toHaveProperty('clock');
    });

    it('plans a dependency that use does not name, with no extras', () => {
      const plans = planServices(LEGACY, { legacy: { code: '/var/www', clock: true }, nginx: {} });
      expect(plans.map((plan) => plan.name)).toEqual(['db', 'legacy', 'nginx']);
      expect(plans[0]).not.toHaveProperty('code');
    });

    it('plans the roots and the services they reach through depends_on, with the extras of use, and leaves out the rest', () => {
      const plans = planServices(LEGACY, { legacy: { code: '/var/www', clock: true }, nginx: {} }, ['legacy']);
      expect(plans.map((plan) => plan.name)).toEqual(['db', 'legacy']);
      expect(plans[1]).toMatchObject({ code: '/var/www', clock: true });
      expect(planServices(LEGACY, { nginx: {} }, [])).toEqual([]);
    });
  });

  it('leaves out published host ports, networks, restart, container_name and profiles', () => {
    const plan = planOf({
      image: 'x',
      ports: [{ target: 80, published: '8080', protocol: 'tcp' }],
      networks: { back: null },
      restart: 'always',
      container_name: 'fixed',
      profiles: ['debug'],
    } as ComposeService);
    expect(JSON.stringify(plan)).not.toMatch(/8080|back|always|fixed|debug|networks|restart|container_name|profiles/);
  });

  it('leaves out labels, logging, deploy, pull_policy and x- keys: the plan is the one without them', () => {
    const plan = planOf({
      image: 'x',
      labels: { a: 'b' },
      logging: { driver: 'json-file' },
      deploy: { replicas: 2 },
      pull_policy: 'always',
      'x-common': { a: 1 },
    } as unknown as ComposeService);
    expect(plan).toEqual(planOf({ image: 'x' }));
  });

  it('takes a plain service as compose prints it: nulls, empty lists and maps, networks and x- keys pass', () => {
    const plain = {
      image: 'x',
      command: null,
      entrypoint: null,
      networks: { default: null },
      environment: {},
      volumes: [],
      depends_on: {},
      'x-note': { a: 1 },
    } as unknown as ComposeService;
    expect(planOf(plain)).toEqual(planOf({ image: 'x' }));
  });

  it('takes tmpfs as one entry or a list, shm_size, ulimits, platform and hostname as the plan fields', () => {
    expect(
      planOf({
        image: 'x',
        tmpfs: '/run',
        shm_size: 67108864,
        ulimits: { nofile: 1024, core: { soft: 0, hard: 5 } },
        platform: 'linux/amd64',
        hostname: 'api',
      }),
    ).toMatchObject({
      tmpfs: ['/run'],
      shmSize: '67108864',
      ulimits: [
        { name: 'nofile', soft: 1024, hard: 1024 },
        { name: 'core', soft: 0, hard: 5 },
      ],
      platform: 'linux/amd64',
      hostname: 'api',
    });
    expect(planOf({ image: 'x', tmpfs: ['/run', '/tmp:size=1m'] }).tmpfs).toEqual(['/run', '/tmp:size=1m']);
  });

  it('reads a ulimit that compose leaves out as zero, so an empty pair is 0:0', () => {
    expect(planOf({ image: 'x', ulimits: { core: {} } }).ulimits).toEqual([{ name: 'core', soft: 0, hard: 0 }]);
  });

  it('sets no field for init false or a null hostname', () => {
    const plan = planOf({ image: 'x', init: false, hostname: null } as unknown as ComposeService);
    expect(plan).not.toHaveProperty('init');
    expect(plan).not.toHaveProperty('hostname');
  });

  describe('mounts at a path the server mounts into the service', () => {
    const use = { clock: true, code: '/var/www' };

    it('leaves out a mount exactly at the clock directory or the code path, since the server mounts those', () => {
      const plan = planOf(
        {
          image: 'x',
          volumes: [
            { type: 'bind', source: '/work/a', target: '/swarmloop/clock' },
            { type: 'volume', source: 'cache', target: '/var/www' },
          ],
          secrets: [{ source: 's', target: '/var/www' }],
          configs: [{ source: 'c', target: '/swarmloop/clock' }],
          tmpfs: ['/swarmloop/clock:size=1m', '/var/www'],
        },
        { secrets: { s: { file: '/work/s' } }, configs: { c: { file: '/work/c' } } },
        use,
      );
      expect(plan.repoMounts).toEqual([]);
      expect(plan.namedVolumes).toEqual([]);
      expect(plan.tmpfs).toEqual([]);
    });

    it('keeps a mount inside the code path, since docker creates its mount point in the copy', () => {
      const plan = planOf(
        {
          image: 'x',
          volumes: [
            { type: 'volume', source: 'cache', target: '/var/www/cache' },
            { type: 'bind', source: '/work/mods', target: '/var/www/node_modules' },
          ],
          secrets: [{ source: 's', target: '/var/www/secret' }],
          tmpfs: ['/var/www/tmp'],
        },
        { secrets: { s: { file: '/work/s' } } },
        use,
      );
      expect(plan.namedVolumes).toEqual([{ name: 'cache', target: '/var/www/cache', readonly: false }]);
      expect(plan.repoMounts).toEqual([
        { path: 'mods', target: '/var/www/node_modules', readonly: false },
        { path: 's', target: '/var/www/secret', readonly: true },
      ]);
      expect(plan.tmpfs).toEqual(['/var/www/tmp']);
    });

    it('refuses a mount inside the clock directory by service and key, since docker cannot create it under the clock', () => {
      expect(() =>
        planOf({ image: 'x', volumes: [{ type: 'volume', source: 'data', target: '/swarmloop/clock/sub' }] }, {}, use),
      ).toThrow('service svc: "volumes" has the mount /swarmloop/clock/sub inside /swarmloop/clock');
    });

    it('refuses a named volume with subpath or nocopy by service and key, and takes the plain long form', () => {
      expect(() =>
        planOf({ image: 'x', volumes: [{ type: 'volume', source: 'd', target: '/srv', volume: { subpath: 'a' } }] }),
      ).toThrow('service svc: "volumes.volume.subpath"');
      expect(() =>
        planOf({ image: 'x', volumes: [{ type: 'volume', source: 'd', target: '/srv', volume: { nocopy: true } }] }),
      ).toThrow('service svc: "volumes.volume.nocopy"');
      expect(
        planOf({ image: 'x', volumes: [{ type: 'volume', source: 'd', target: '/srv', volume: {} }] }).namedVolumes,
      ).toEqual([{ name: 'd', target: '/srv', readonly: false }]);
    });

    it('leaves out a named volume with subpath or nocopy at a server path, since the server mounts that path', () => {
      const atCode = planOf(
        { image: 'x', volumes: [{ type: 'volume', source: 'd', target: '/var/www', volume: { subpath: 'a' } }] },
        {},
        { code: '/var/www' },
      );
      expect(atCode.namedVolumes).toEqual([]);
      const atClock = planOf(
        {
          image: 'x',
          volumes: [{ type: 'volume', source: 'd', target: '/swarmloop/clock', volume: { nocopy: true } }],
        },
        {},
        { clock: true },
      );
      expect(atClock.namedVolumes).toEqual([]);
    });

    it('keeps a repository folder exactly at the code path, and a sibling path', () => {
      const plan = planOf(
        {
          image: 'x',
          volumes: [
            { type: 'bind', source: '/work/app', target: '/var/www' },
            { type: 'bind', source: '/work/data', target: '/var/www-data' },
          ],
        },
        {},
        use,
      );
      expect(plan.repoMounts).toEqual([
        { path: 'app', target: '/var/www', readonly: false },
        { path: 'data', target: '/var/www-data', readonly: false },
      ]);
    });

    it('plans a code path with a trailing slash as its one spelling, so a folder at it still fills the copy', () => {
      const plan = planOf(
        { image: 'x', volumes: [{ type: 'bind', source: '/work/app', target: '/var/www' }] },
        {},
        { code: '/var/www/' },
      );
      expect(plan.code).toBe('/var/www');
      expect(plan.repoMounts).toEqual([{ path: 'app', target: '/var/www', readonly: false }]);
    });

    it('plans a folder bound at a trailing-slash path exactly at the code path, with the same spelling, so it fills the copy', () => {
      const plan = planOf(
        { image: 'x', volumes: [{ type: 'bind', source: '/work/app', target: '/var/www/' }] },
        {},
        { code: '/var/www' },
      );
      expect(plan.repoMounts).toEqual([{ path: 'app', target: '/var/www', readonly: false }]);
    });

    it('drops nothing when the service takes neither the clock nor a code copy', () => {
      const plan = planOf({
        image: 'x',
        volumes: [{ type: 'bind', source: '/work/a', target: '/srv/a' }],
        tmpfs: ['/srv/t'],
      });
      expect(plan.repoMounts).toEqual([{ path: 'a', target: '/srv/a', readonly: false }]);
      expect(plan.tmpfs).toEqual(['/srv/t']);
    });
  });

  describe('what it refuses, naming the service and the key', () => {
    const base: ComposeService = { image: 'x' };
    const secrets = { secrets: { s: { file: '/work/s' }, out: { file: '/etc/passwd' }, none: {} } };

    it.each<[string, ComposeService, string]>([
      ['privileged', { ...base, privileged: true }, 'privileged'],
      ['cap_add', { ...base, cap_add: ['SYS_ADMIN'] }, 'cap_add'],
      ['devices', { ...base, devices: ['/dev/fuse'] }, 'devices'],
      ['network_mode', { ...base, network_mode: 'host' }, 'network_mode'],
      ['pid', { ...base, pid: 'host' }, 'pid'],
      ['ipc', { ...base, ipc: 'host' }, 'ipc'],
      ['a bind from outside /work', { ...base, volumes: [{ type: 'bind', source: '/etc', target: '/x' }] }, 'volumes'],
      [
        'a bind from /workspace',
        { ...base, volumes: [{ type: 'bind', source: '/workspace/x', target: '/x' }] },
        'volumes',
      ],
      [
        'a bind that climbs out of /work',
        { ...base, volumes: [{ type: 'bind', source: '/work/../etc', target: '/x' }] },
        'volumes',
      ],
      [
        'the Docker socket as a source',
        { ...base, volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/x' }] },
        'volumes',
      ],
      [
        'the Docker socket from inside /work',
        { ...base, volumes: [{ type: 'bind', source: '/work/docker.sock', target: '/x' }] },
        'volumes',
      ],
      [
        'the Docker socket as a target',
        { ...base, volumes: [{ type: 'volume', source: 'v', target: '/var/run/docker.sock' }] },
        'volumes',
      ],
      ['a mount type tmpfs', { ...base, volumes: [{ type: 'tmpfs', target: '/tmp' }] }, 'volumes'],
      ['a target with a comma', { ...base, volumes: [{ type: 'volume', source: 'v', target: '/a,b' }] }, 'volumes'],
      ['a build context outside /work', { build: { context: '/etc' } }, 'build.context'],
      ['a build URL with no commit', { build: { context: 'https://example.com/repo.git' } }, 'build.context'],
      ['a build URL with a short commit', { build: { context: 'https://example.com/r.git#abc123' } }, 'build.context'],
      ['a build URL with a branch', { build: { context: 'https://example.com/r.git#main' } }, 'build.context'],
      [
        'an https build URL with no .git path, which docker would not read as git',
        { build: { context: `https://example.com/repo#${commit}` } },
        'build.context',
      ],
      ['a docker image as the main context', { build: { context: 'docker-image://node:22' } }, 'build.context'],
      [
        'an additional context outside /work',
        { build: { context: '/work/x', additional_contexts: { lib: '/etc' } } },
        'build.additional_contexts.lib',
      ],
      [
        'a Dockerfile that leaves the repository',
        { build: { context: '/work/x', dockerfile: '../../y' } },
        'build.dockerfile',
      ],
      [
        'an absolute Dockerfile inside a git address',
        { build: { context: `https://example.com/r.git#${commit}`, dockerfile: '/x/D' } },
        'build.dockerfile',
      ],
      ['neither image nor build', {}, 'image'],
      ['a secret from outside the repository', { ...base, secrets: ['out'] }, 'secrets'],
      ['a secret with no file', { ...base, secrets: ['none'] }, 'secrets'],
      ['a secret the project does not declare', { ...base, secrets: ['missing'] }, 'secrets'],
      ['a config from outside the repository', { ...base, configs: ['out'] }, 'configs'],
      ['an unknown depends_on condition', { ...base, depends_on: { a: { condition: 'service_wat' } } }, 'depends_on'],
      ['a key the classification does not know', { ...base, read_only: false } as ComposeService, 'read_only'],
      [
        'a build key the plan does not know',
        { build: { context: '/work/x', cache_from: ['x'] } } as ComposeService,
        'build.cache_from',
      ],
    ])('%s', (_label, service, key) => {
      const failure = (() => {
        try {
          planServices(one(service, { ...secrets, configs: secrets.secrets }), { svc: {} });
          return undefined;
        } catch (error) {
          return error;
        }
      })();
      expect(failure).toBeInstanceOf(ServicesFailed);
      expect((failure as Error).message).toMatch(new RegExp(`^service svc: "${key}" `));
      expect((failure as ServicesFailed).service).toBe('svc');
    });

    it('a service, even one only a dependency, whose name docker names and volumes cannot take', () => {
      const project: ComposeProject = {
        services: {
          php_fpm: { image: 'x' },
          web: { image: 'y', depends_on: { php_fpm: { condition: 'service_started' } } },
        },
      };
      expect(() => planServices(project, { web: {} })).toThrow(/^service php_fpm: "name" is not a service name/);
    });

    it('a use entry for a service the read lacks, named as that service', () => {
      const failure = (() => {
        try {
          planServices(one(base), { ghost: {} });
          return undefined;
        } catch (error) {
          return error;
        }
      })();
      expect(failure).toBeInstanceOf(ServicesFailed);
      expect((failure as Error).message).toContain('service ghost: "use" names a service');
      expect((failure as ServicesFailed).service).toBe('ghost');
    });

    it('a repository and commit for a service that does not build', () => {
      expect(() => planServices(one(base), { svc: { repository: 'legacy', commit } })).toThrow(
        'service svc: "use.svc.repository" is only for a service that builds',
      );
    });
  });

  describe('a recorded nginx, php-fpm and PostgreSQL project, through the launch arguments', () => {
    const network = servicesNetworkName('PROJ-1', 'implement', 1);
    const context = (image: string): ServiceRunContext => ({
      network,
      image,
      runKey: 'PROJ-1',
      step: 'implement',
      attemptId: 'attempt-1',
      served: { cpuSlice: null, cpuShares: 1024 },
    });
    const plans = planServices(LEGACY, { legacy: { code: '/var/www', clock: true }, nginx: {} });
    const argsOf = (name: string) => {
      const plan = plans.find((one) => one.name === name);
      if (!plan) {
        throw new Error(`no plan for ${name}`);
      }
      return serviceRunArgs(plan, context(`${name}-image`));
    };

    it('orders the services by what they depend on, with db healthy and nginx ready on its container port', () => {
      const byName = Object.fromEntries(plans.map((plan) => [plan.name, plan]));
      expect(byName.nginx?.dependsOn).toEqual([
        { service: 'legacy', condition: 'service_started' },
        { service: 'db', condition: 'service_healthy' },
      ]);
      expect(byName.legacy?.dependsOn).toEqual([{ service: 'db', condition: 'service_healthy' }]);
      expect(byName.db?.ready).toEqual({ kind: 'healthy' });
      expect(byName.nginx?.ready).toEqual({ kind: 'port', port: 80 });
      expect(byName.legacy?.ready).toEqual({ kind: 'port', port: 9000 });
    });

    it('runs legacy as compose says, with its entrypoint, its mounts at their targets, the copy and the clock', () => {
      const args = argsOf('legacy');
      expect(args[args.indexOf('--user') + 1]).toBe('www-data');
      expect(args[args.indexOf('--workdir') + 1]).toBe('/var/www');
      expect(args[args.indexOf('--entrypoint') + 1]).toBe('docker-php-entrypoint');
      expect(args.slice(-2)).toEqual(['legacy-image', 'php-fpm']);
      const mounts = args.flatMap((arg, at) => (arg === '--mount' ? [args[at + 1]] : []));
      expect(mounts).toContain(`type=volume,src=${network}-repo-legacy-0,dst=/usr/local/etc/php/php.ini,readonly=true`);
      expect(mounts).toContain(`type=volume,src=${network}-code-legacy,dst=/var/www,readonly=false`);
      expect(mounts).toContain(`type=volume,src=${network}-clock,dst=/swarmloop/clock,readonly=true`);
    });

    it('runs db with its healthcheck, its named volume and its in-repository secret', () => {
      const args = argsOf('db');
      expect(args[args.indexOf('--health-cmd') + 1]).toBe('pg_isready -U app');
      const mounts = args.flatMap((arg, at) => (arg === '--mount' ? [args[at + 1]] : []));
      expect(mounts).toEqual([
        `type=volume,src=${network}-repo-db-0,dst=/run/secrets/dbpass,readonly=true`,
        `type=volume,src=${network}-volume-pgdata,dst=/var/lib/postgresql/data,readonly=false`,
      ]);
    });

    it.each(['db', 'legacy', 'nginx'])('gives %s no added power, no read-only root and no host path', (name) => {
      const text = argsOf(name).join(' ');
      for (const refused of [
        '--cap-add',
        '--privileged',
        '--read-only',
        'type=bind',
        'docker.sock',
        '-p ',
        '--publish',
      ]) {
        expect(text).not.toContain(refused);
      }
    });
  });

  describe('a service with its own clock mount, a code copy and the new keys, through the create arguments', () => {
    const network = servicesNetworkName('PROJ-1', 'implement', 1);
    const context: ServiceRunContext = {
      network,
      image: 'api-image',
      runKey: 'PROJ-1',
      step: 'implement',
      attemptId: 'attempt-1',
      served: { cpuSlice: null, cpuShares: 1024 },
    };
    const api = {
      image: 'x',
      volumes: [
        { type: 'bind', source: '/work/clock', target: '/swarmloop/clock' },
        { type: 'bind', source: '/work/app', target: '/srv/app' },
      ],
      tmpfs: ['/run', '/swarmloop/clock:size=1m'],
      shm_size: '64m',
      init: true,
      ulimits: { nofile: { soft: 1024, hard: 2048 } },
      platform: 'linux/amd64',
      hostname: 'api',
      labels: { a: 'b' },
      logging: { driver: 'none' },
      deploy: { replicas: 1 },
      pull_policy: 'always',
      networks: { default: null },
      restart: 'always',
      container_name: 'fixed',
      profiles: ['debug'],
      'x-note': { a: 1 },
    } as unknown as ComposeService;
    const [plan] = planServices(one(api), { svc: { code: '/var/www', clock: true } });
    if (!plan) {
      throw new Error('no plan');
    }
    const args = serviceCreateArgs(plan, context);
    const mounts = args.flatMap((arg, at) => (arg === '--mount' ? [args[at + 1] ?? ''] : []));

    it('mounts exactly one clock file at /swarmloop/clock and one copy at the code path', () => {
      expect(mounts.filter((mount) => mount.includes(',dst=/swarmloop/clock,'))).toEqual([
        `type=volume,src=${network}-clock,dst=/swarmloop/clock,readonly=true`,
      ]);
      expect(mounts.filter((mount) => mount.includes(',dst=/var/www,'))).toEqual([
        `type=volume,src=${network}-code-svc,dst=/var/www,readonly=false`,
      ]);
    });

    it('gives the plain docker flag of each new key, and only the tmpfs entry outside the server paths', () => {
      const flag = (name: string) => args.flatMap((arg, at) => (arg === name ? [args[at + 1] ?? ''] : []));
      expect(flag('--tmpfs')).toEqual(['/run']);
      expect(flag('--shm-size')).toEqual(['64m']);
      expect(args).toContain('--init');
      expect(flag('--ulimit')).toEqual(['nofile=1024:2048']);
      expect(flag('--platform')).toEqual(['linux/amd64']);
      expect(flag('--hostname')).toEqual(['api']);
    });
  });
});
