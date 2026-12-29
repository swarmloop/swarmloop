import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { WorkPeaks } from '../../history/visits/work-peaks';
import { RENDER_PROXY_IP } from '../../sandbox/containers/egress';
import { RENDER_SERVER_ADDRESS } from '../../sandbox/render/relay/listener';
import { STEADY_NOW } from '../../sandbox/render/steady-page';
import { pathKind } from './repository-paths';
import { SERVICE_READY_WAIT_MS } from './service-start';
import { REPO, world } from './with-services.spec-helpers';
import { ServicesFailed } from './failed';
import type { ServicesScope } from './with-services';
import type { ComposeProject } from './compose/plan';
import { imagesOf } from './compose/images';

/** The first line of a services failure of the spec's start: its repository, commit and compose file, once. */
const ORIGIN = `repository legacy, commit ${REPO.commit}, path docker-compose.yml`;

jest.mock('./call/handler');
jest.mock('./compose/read');
jest.mock('./repository-paths');
jest.mock('./compose/images');
jest.mock('../../sandbox/images/service-volumes');

const NETWORK = 'swarmloop-check-PROJ-1-1';
const container = (name: string) => `${NETWORK}-${name}`;
const at = (events: string[], text: string) => events.findIndex((event) => event.startsWith(text));

describe('ProjectServices.withServices', () => {
  describe('the start', () => {
    it('creates and starts the services in the order of depends_on, each after the one it depends on is ready', async () => {
      const { services, events, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const order = events.filter((event) => /^(create|start) /.test(event));
      expect(order).toEqual([
        `create ${container('db')}`,
        `start ${container('db')}`,
        `create ${container('app')}`,
        `start ${container('app')}`,
        `create ${container('worker')}`,
        `start ${container('worker')}`,
      ]);
    });

    it('waits for each service by its own rule: db healthy, app on its port, worker running', async () => {
      const { services, events, input, network, elapsed } = world({
        states: {
          db: (_ms, asked) => ({
            Status: 'running',
            Running: true,
            Health: { Status: asked < 2 ? 'starting' : 'healthy' },
          }),
        },
      });
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      expect(elapsed()).toBe(3_000);
      const probes = events.filter((event) => event.startsWith('probe'));
      expect(probes).toEqual([`probe 10.9.0.${container('app').length} 8080`]);
      expect(at(events, `start ${container('worker')}`)).toBeGreaterThan(at(events, 'probe'));
    });

    it('fails a service that is not ready within 300 s with the tail of its log, and removes everything', async () => {
      const { services, events, input, network, elapsed } = world({
        states: { db: () => ({ Status: 'running', Running: true, Health: { Status: 'starting' } }) },
        logs: { [container('db')]: 'database system is starting up' },
      });
      const error: unknown = await services
        .withServices({ ...input(), network }, () => Promise.resolve())
        .catch((caught: unknown) => caught);
      expect((error as Error).message).toBe(
        `${ORIGIN}\nservice db did not start within 300 s\nthe end of its log:\ndatabase system is starting up`,
      );
      expect(elapsed()).toBeGreaterThanOrEqual(SERVICE_READY_WAIT_MS);
      expect(events.slice(-4)).toEqual([
        `rm -f -v ${container('db')}`,
        `rm -f -v ${container('app')}`,
        `rm -f -v ${container('worker')}`,
        'volumes removed',
      ]);
    });

    it('gets the image of each service of the compose file before it makes a volume or starts a container', async () => {
      const { services, events, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      expect(events.filter((event) => event.startsWith('image '))).toEqual(['image db', 'image app', 'image worker']);
    });

    it('reads the compose file of the services at the repository, for the services it uses', async () => {
      const { services, input, network, composeRequests } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      expect(composeRequests).toEqual([
        {
          repoPath: REPO.path,
          file: 'docker-compose.yml',
          names: ['db', 'app', 'worker'],
          runKey: 'PROJ-1',
          step: 'implement',
          attemptId: 'attempt-1',
        },
      ]);
    });
  });

  describe('repository paths', () => {
    it('copies a single file into the created container before it starts, and leaves it out of the mounts', async () => {
      const { services, events, created, input, network } = world({ kinds: { 'secrets/db.txt': 'file' } });
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const copied = at(events, `cp ${container('app')}:/ file secrets/db.txt as run/secrets/dbpass`);
      expect(copied).toBeGreaterThan(at(events, `create ${container('app')}`));
      expect(copied).toBeLessThan(at(events, `start ${container('app')}`));
      const app = created.find((args) => args.includes(container('app')));
      expect(app?.join(' ')).not.toContain('/run/secrets');
    });

    it('fails the service when the copy of a file fails, with the error output of docker, and starts nothing after it', async () => {
      const { services, events, input, network } = world({
        kinds: { 'secrets/db.txt': 'file' },
        copyFails: 'Error: unexpected EOF',
      });
      await expect(services.withServices({ ...input(), network }, () => Promise.resolve())).rejects.toThrow(
        'service app did not start:\ncopying secrets/db.txt to /run/secrets/dbpass failed: docker cp ended with exit code 1:\nError: unexpected EOF',
      );
      expect(events).not.toContain(`start ${container('app')}`);
    });

    it('stops a copy that does not end in time, and fails the service', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const { services, events, input, network } = world({ kinds: { 'secrets/db.txt': 'file' }, copyHangs: true });
        const failed = services.withServices({ ...input(), network }, () => Promise.resolve()).catch((e: unknown) => e);
        while (!events.includes('cp killed') && !events.some((event) => event.startsWith('cp '))) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        jest.advanceTimersByTime(60_000);
        expect(((await failed) as Error).message).toBe(
          `${ORIGIN}\nservice app did not start:\ncopying secrets/db.txt to /run/secrets/dbpass failed: docker cp did not end within 60 s and was stopped`,
        );
        expect(events).toContain('cp killed');
      } finally {
        jest.useRealTimers();
      }
    });

    it('fills a volume from a folder of the commit and mounts it in the created container', async () => {
      const { services, events, created, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const volume = `${NETWORK}-repo-db-0`;
      expect(at(events, `fill ${volume} folder db/init`)).toBeGreaterThanOrEqual(0);
      expect(at(events, `fill ${volume}`)).toBeLessThan(at(events, `create ${container('db')}`));
      const db = created.find((args) => args.includes(container('db')));
      expect(db).toContain(`type=volume,src=${volume},dst=/docker-entrypoint-initdb.d,readonly=false`);
    });

    it('refuses a path the commit does not have, as a service that did not start', async () => {
      const { services, input, network } = world();
      jest.mocked(pathKind).mockRejectedValue(new Error('service db did not start:\nmissing'));
      await expect(services.withServices({ ...input(), network }, () => Promise.resolve())).rejects.toThrow('missing');
    });

    it('uses the folder at the target of `code` as the copy, and makes no copy from the image', async () => {
      const project: ComposeProject = {
        services: {
          app: {
            image: 'app:1',
            volumes: [{ type: 'bind', source: '/work/legacy', target: '/var/www' }],
          },
        },
      };
      const { services, events, created, input, network } = world({ project });
      const use = { app: { code: '/var/www' } };
      await services.withServices({ ...input({ services: { compose: 'c.yml', use } }), network }, () =>
        Promise.resolve(),
      );
      expect(at(events, `fill ${NETWORK}-code-app folder legacy`)).toBeGreaterThanOrEqual(0);
      expect(events.some((event) => event.startsWith('copy '))).toBe(false);
      expect(created[0]).toContain(`type=volume,src=${NETWORK}-code-app,dst=/var/www,readonly=false`);
      expect(created[0]?.filter((arg) => arg.includes('-repo-app'))).toEqual([]);
    });
  });

  describe('volumes', () => {
    it('makes the named volumes, a copy for a `code` of the image and the clock file at SWARMLOOP_NOW before any start', async () => {
      const { services, events, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const firstStart = at(events, 'start');
      for (const made of [
        `named ${NETWORK}-volume-pgdata`,
        `copy ${NETWORK}-code-app of app:image:/var/www`,
        `clock ${STEADY_NOW}`,
      ]) {
        expect(at(events, made)).toBeGreaterThanOrEqual(0);
        expect(at(events, made)).toBeLessThan(firstStart);
      }
    });

    it('makes no clock file when no service takes the clock', async () => {
      const { services, events, input, network } = world();
      const use = { db: {}, app: {}, worker: {} };
      await services.withServices({ ...input({ services: { compose: 'c.yml', use } }), network }, () =>
        Promise.resolve(),
      );
      expect(events.some((event) => event.startsWith('clock'))).toBe(false);
    });
  });

  describe('the memory cap', () => {
    const memoryOf = (args: string[]) => args[args.indexOf('--memory') + 1];

    it('gives every service the memory cap of the container it serves, when the work names none', async () => {
      const { services, created, input, network } = world({ memoryCap: 8_000_000_000 });
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      expect(created.map(memoryOf)).toEqual(['8000000000b', '8000000000b', '8000000000b']);
    });

    it('keeps the cap that the work names, as the agent does for its step', async () => {
      const { services, created, input, network } = world({ memoryCap: 8_000_000_000 });
      const served = { cpuSlice: null, cpuShares: 1024, memoryCapBytes: 2_000_000_000 };
      await services.withServices({ ...input({ served }), network }, () => Promise.resolve());
      expect(created.map(memoryOf)).toEqual(['2000000000b', '2000000000b', '2000000000b']);
    });
  });

  describe('a failure of what a service needs', () => {
    const cases: [string, Partial<Parameters<typeof world>[0]>, string][] = [
      [
        'its copy of the code',
        { volumeFails: { call: 'createCopy', error: new SwarmloopError('cp: /var/www: No such file') } },
        'service app did not start:\ncp: /var/www: No such file',
      ],
      [
        'a folder of the repository',
        { volumeFails: { call: 'fillFromTar', error: new SwarmloopError('tar: short read') } },
        'service db did not start:\ntar: short read',
      ],
      [
        'a named volume',
        { volumeFails: { call: 'createNamed', error: new SwarmloopError('volume exists') } },
        'service db did not start:\nvolume exists',
      ],
      [
        'the clock file',
        { volumeFails: { call: 'createClock', error: new SwarmloopError('no space left') } },
        'service app did not start:\nno space left',
      ],
    ];

    it.each(cases)(
      'is the service that did not start when %s cannot be made, and removes what was made',
      async (_what, options, message) => {
        const { services, events, input, network } = world(options);
        const error: unknown = await services
          .withServices({ ...input(), network }, () => Promise.resolve())
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ServicesFailed);
        expect((error as Error).message).toBe(`${ORIGIN}\n${message}`);
        expect(events).not.toContain(`create ${container('db')}`);
        expect(events.at(-1)).toBe('volumes removed');
      },
    );

    it('keeps the origin an image failure was given, so the line is named once', async () => {
      const { services, input, network } = world();
      const failed = new ServicesFailed('service db did not build:\nboom', 'db', {
        repository: 'billing',
        commit: 'b'.repeat(40),
        path: 'Dockerfile',
      });
      jest.mocked(imagesOf).mockRejectedValueOnce(failed);
      const error: unknown = await services
        .withServices({ ...input(), network }, () => Promise.resolve())
        .catch((caught: unknown) => caught);
      expect((error as Error).message).toBe(
        `repository billing, commit ${'b'.repeat(40)}, path Dockerfile\nservice db did not build:\nboom`,
      );
    });

    it('is a failure of the call when the handler cannot bind', async () => {
      const { services, events, input, network } = world({ handlerFails: new Error('EADDRNOTAVAIL') });
      const error: unknown = await services
        .withServices({ ...input(), network }, () => Promise.resolve())
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServicesFailed);
      expect((error as Error).message).toBe(
        `${ORIGIN}\nthe call into the services could not be opened:\nEADDRNOTAVAIL`,
      );
      expect(events.at(-1)).toBe('volumes removed');
    });
  });

  describe('the repositories of a build', () => {
    it('are the repositories of the run, read once from its `repos` document', async () => {
      const { services, input, network, imageDeps } = world({ repos: 'billing\nlegacy\n' });
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      await expect(imageDeps[0]?.repositories()).resolves.toEqual(['billing', 'legacy']);
    });
  });

  describe('the whole of a long output', () => {
    const whole = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
    const logOf = (folder: string, name: string) =>
      join(folder, 'data', 'runs', 'PROJ-1', 'logs', `${NETWORK}-${name}-log.txt`);

    it('that compose prints goes to a run log file of the run, and the tail says where it is', async () => {
      const { services, input, network, composeDeps, folder } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const tail = await composeDeps[0]?.keep('compose', whole);
      expect(tail).toContain('… 40 earlier lines not shown; the whole output: /work/logs/');
      expect(readFileSync(logOf(folder, 'compose'), 'utf8')).toBe(whole);
    });

    it('that a fill prints goes to a run log file too, and a short one makes no file', async () => {
      const { services, input, network, volumeDeps, folder } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const keep = volumeDeps[0]?.keep;
      expect(await keep?.('volume a b', 'short')).toBe('short');
      expect(existsSync(logOf(folder, 'volume-a-b'))).toBe(false);
      expect(await keep?.('volume a b', whole)).toContain('earlier lines not shown');
      expect(readFileSync(logOf(folder, 'volume-a-b'), 'utf8')).toBe(whole);
    });
  });

  describe('the scope', () => {
    it('gives the work the addresses, the names and the door, the call URL and the copy and clock volumes', async () => {
      const { services, input, network } = world();
      const scope = await services.withServices({ ...input(), network }, (seen) => Promise.resolve(seen));
      expect(scope?.addresses).toEqual(['db', 'app', 'worker'].map((name) => `10.9.0.${container(name).length}`));
      expect(scope?.launch).toEqual({
        hosts: ['db', 'app', 'worker', '10.9.0.2'],
        env: [{ name: 'SWARMLOOP_SERVICES_URL', value: 'http://10.9.0.2:9223' }],
        volumes: [
          { volume: `${NETWORK}-code-app`, containerPath: '/swarmloop/services/app' },
          { volume: `${NETWORK}-clock`, containerPath: '/swarmloop/clock' },
        ],
      });
      expect(scope?.launch.network).toBeUndefined();
    });

    it('opens the call for these services only, and the door of the proxy to its handler', async () => {
      const { services, events, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      expect(events).toContain(`handler for db app worker bound to ${RENDER_SERVER_ADDRESS} for ${RENDER_PROXY_IP}`);
      expect(events).toContain('door 10.9.0.2 to 198.19.0.4:41000');
    });
  });

  describe('the service containers in the running work', () => {
    const START = 'PROJ-1/implement/services';

    it('counts each under the start it serves, samples it and notes its peak under its service key', async () => {
      const { services, input, network, work, statsAsked } = world();
      const peaks = new WorkPeaks();
      let during: ReturnType<typeof work.containers> = [];
      let load: ReturnType<typeof work.load> | undefined;
      await services.withServices({ ...input({ start: START, peaks }), network }, () => {
        during = work.containers();
        load = work.load();
        return Promise.resolve();
      });
      expect(during.map((one) => [one.kind, one.start])).toEqual([
        ['service', START],
        ['service', START],
        ['service', START],
      ]);
      expect(statsAsked).toEqual(['db', 'app', 'worker'].map(container));
      expect(peaks.list().map((peak) => peak.key)).toEqual(
        ['db', 'app', 'worker'].map((name) => ({ repository: 'legacy', kind: 'service', name })),
      );
      expect(load).toMatchObject({ agents: 0, checks: 0, setups: 0 });
    });

    it('counts a service with no start by its own sample', async () => {
      const { services, input, network, work } = world();
      let during: ReturnType<typeof work.containers> = [];
      await services.withServices({ ...input(), network }, () => {
        during = work.containers();
        return Promise.resolve();
      });
      expect(during.map((one) => one.start)).toEqual([undefined, undefined, undefined]);
    });

    it('ends them with the work, also when it fails', async () => {
      const { services, input, network, work } = world();
      await services.withServices({ ...input({ start: START }), network }, () => Promise.resolve());
      expect(work.containers()).toEqual([]);
      await expect(
        services.withServices({ ...input({ start: START }), network }, () => Promise.reject(new Error('stopped'))),
      ).rejects.toThrow('stopped');
      expect(work.containers()).toEqual([]);
    });
  });

  describe('the end', () => {
    const removed = ['door released', 'handler closed'];

    it('releases the door, closes the handler, removes the containers and then the volumes when the work ends well', async () => {
      const { services, events, input, network } = world();
      await services.withServices({ ...input(), network }, () => Promise.resolve());
      const end = events.slice(at(events, 'door released'));
      expect(end).toEqual([
        ...removed,
        `rm -f -v ${container('db')}`,
        `rm -f -v ${container('app')}`,
        `rm -f -v ${container('worker')}`,
        'volumes removed',
      ]);
    });

    it('does the same when the work fails, and rethrows its failure', async () => {
      const { services, events, input, network } = world();
      await expect(
        services.withServices({ ...input(), network }, () => Promise.reject(new Error('the test failed'))),
      ).rejects.toThrow('the test failed');
      expect(events.slice(at(events, 'door released'))).toEqual([
        ...removed,
        `rm -f -v ${container('db')}`,
        `rm -f -v ${container('app')}`,
        `rm -f -v ${container('worker')}`,
        'volumes removed',
      ]);
    });

    it('removes what was made when a start fails half way, and only what was reached', async () => {
      const { services, events, input, network } = world({
        createFails: { container: container('app'), error: new Error('no space left') },
      });
      await expect(services.withServices({ ...input(), network }, () => Promise.resolve())).rejects.toThrow(
        'service app did not start:\nno space left',
      );
      expect(events).not.toContain('door released');
      expect(events).not.toContain('handler closed');
      expect(events).toContain(`rm -f -v ${container('db')}`);
      expect(events.at(-1)).toBe('volumes removed');
    });

    it('keeps the failure of the work when a removal fails, and logs the volumes left to the sweep', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { services, input, network } = world({ removeFails: true, leftVolumes: [`${NETWORK}-clock`] });
      await expect(
        services.withServices({ ...input(), network }, () => Promise.reject(new Error('the test failed'))),
      ).rejects.toThrow('the test failed');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${NETWORK}-clock`));
      warn.mockRestore();
    });
  });

  describe('docker that does not answer', () => {
    it('is the docker wait when a start fails and docker does not answer', async () => {
      const { services, input, network } = world({
        createFails: { container: container('db'), error: new Error('cannot connect to the docker daemon') },
        dockerDown: true,
      });
      await expect(services.withServices({ ...input(), network }, () => Promise.resolve())).rejects.toMatchObject({
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
      });
    });

    it('does not turn the failure of the work into a wait', async () => {
      const { services, input, network } = world({ dockerDown: true });
      await expect(
        services.withServices({ ...input(), network }, () => Promise.reject(new Error('the test failed'))),
      ).rejects.toThrow('the test failed');
    });
  });

  describe('with no services', () => {
    it.each([
      ['no services config', undefined],
      ['an empty use', { compose: 'docker-compose.yml', use: {} }],
    ])('starts nothing for %s and gives the work no scope', async (_name, config) => {
      const { services, events, input, network } = world();
      const seen = await services.withServices({ ...input({ services: config }), network }, (scope) =>
        Promise.resolve(scope),
      );
      expect(seen).toBeUndefined();
      expect(events).toEqual([]);
    });

    it('starts nothing for an empty selection, though the services are configured, and gives the work no scope', async () => {
      const { services, events, input, network } = world();
      const seen = await services.withServices({ ...input({ selected: [] }), network }, (scope) =>
        Promise.resolve(scope),
      );
      expect(seen).toBeUndefined();
      expect(events).toEqual([]);
    });
  });
});

describe('ProjectServices.withAgentServices', () => {
  const agent = (hold: { onPaused?: () => void; onWait?: (text: string) => void } = {}) => ({
    runtime: 'codex' as const,
    onPaused: hold.onPaused ?? (() => undefined),
    onWait: hold.onWait ?? (() => undefined),
  });

  it('holds one agent place while the work runs and gives it back after, and makes a network of the step', async () => {
    const { services, gate, input } = world();
    let during = -1;
    let launched: ServicesScope | undefined;
    const result = await services.withAgentServices({ ...input(), ...agent() }, (scope) => {
      during = gate.agentWait('PROJ-1').running;
      launched = scope;
      return Promise.resolve('done');
    });
    expect(result).toBe('done');
    expect(during).toBe(1);
    expect(gate.agentWait('PROJ-1').running).toBe(0);
    const network = 'swarmloop-services-PROJ-1-implement-1';
    expect(launched?.launch.network).toBe(network);
  });

  it('names the containers and volumes after the services network of the step', async () => {
    const { services, events, input } = world();
    await services.withAgentServices({ ...input(), ...agent() }, () => Promise.resolve());
    expect(events).toContain('create swarmloop-services-PROJ-1-implement-1-db');
  });

  it('gives the place back when the start or the work fails', async () => {
    const { services, gate, input } = world({
      createFails: { container: 'swarmloop-services-PROJ-1-implement-1-db', error: new Error('no space left') },
    });
    await expect(services.withAgentServices({ ...input(), ...agent() }, () => Promise.resolve())).rejects.toThrow(
      'no space left',
    );
    expect(gate.agentWait('PROJ-1').running).toBe(0);
    const failing = world();
    await expect(
      failing.services.withAgentServices({ ...failing.input(), ...agent() }, () =>
        Promise.reject(new Error('stopped')),
      ),
    ).rejects.toThrow('stopped');
    expect(failing.gate.agentWait('PROJ-1').running).toBe(0);
  });

  it('makes a second agent wait for the place until the first has ended', async () => {
    const { services, input } = world();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = services.withAgentServices({ ...input(), ...agent() }, () => held);
    const said: string[] = [];
    let secondRan = false;
    const second = services.withAgentServices(
      { ...input({ key: 'PROJ-2' }), ...agent({ onWait: (text) => said.push(text) }) },
      () => Promise.resolve((secondRan = true)),
    );
    for (let turn = 0; turn < 50 && said.length === 0; turn += 1) {
      await Promise.resolve();
    }
    expect(said).toHaveLength(1);
    expect(secondRan).toBe(false);
    release();
    await Promise.all([first, second]);
    expect(secondRan).toBe(true);
  });

  describe('the summed start', () => {
    const GB = 1024 ** 3;
    const START = 'PROJ-1/implement/services';
    const projects = 'legacy\nbilling\n';
    const room = { totalBytes: 8 * GB, cpus: 8 };
    const asRun = { ...agent(), projects };

    it('loads the keys of the agent and its services in one call', async () => {
      const { services, input, loads } = world();
      await services.withAgentServices({ ...input(), ...asRun }, () => Promise.resolve());
      expect(loads).toEqual([
        [
          { repository: projects, kind: 'agent', name: 'implement' },
          ...['db', 'app', 'worker'].map((name) => ({ repository: 'legacy', kind: 'service', name })),
        ],
      ]);
    });

    it('is one start of the summed need, and its scope names the start', async () => {
      const kept = (key: { kind: string }) =>
        key.kind === 'agent' ? { memoryBytes: 2 * GB, cpus: 2 } : { memoryBytes: GB, cpus: 0.5 };
      const world1 = world({ parallel: 10, room, needs: kept });
      let free = 0;
      let held = false;
      let launched: ServicesScope | undefined;
      await world1.services.withAgentServices({ ...world1.input(), ...asRun }, (scope) => {
        free = world1.room?.view()?.freeBytes ?? 0;
        held = world1.room?.has(START) ?? false;
        launched = scope;
        return Promise.resolve();
      });
      expect(free).toBe(3 * GB);
      expect(held).toBe(true);
      expect(world1.room?.has(START)).toBe(false);
      expect(launched?.start).toBe(START);
    });

    it('waits with nothing made while another start holds the room, and starts whole when it leaves', async () => {
      const { services, gate, input, events } = world({ parallel: 10, room });
      const other = await gate.admit(() => undefined, 'OTHER', {
        step: 'review',
        onWait: () => undefined,
        need: { memoryBytes: 3 * GB, cpus: 1 },
        start: 'other',
      });
      const said: string[] = [];
      let ran = false;
      const started = services.withAgentServices(
        { ...input(), ...agent({ onWait: (text) => said.push(text) }), projects },
        () => Promise.resolve((ran = true)),
      );
      for (let turn = 0; turn < 50 && said.length === 0; turn += 1) {
        await Promise.resolve();
      }
      expect(said).toEqual(['waiting for memory: needs 6.0 GB, 5.0 GB free']);
      expect(events).toEqual([]);
      expect(ran).toBe(false);
      other();
      await started;
      expect(ran).toBe(true);
      expect(events).toContain('create swarmloop-services-PROJ-1-implement-1-db');
    });
  });

  it('takes no place and makes no network when there are no services', async () => {
    const { services, gate, input, events } = world();
    const seen = await services.withAgentServices({ ...input({ services: undefined }), ...agent() }, (scope) => {
      expect(gate.agentWait('PROJ-1').running).toBe(0);
      return Promise.resolve(scope);
    });
    expect(seen).toBeUndefined();
    expect(events).toEqual([]);
  });
});
