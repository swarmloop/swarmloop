import 'reflect-metadata';
import { EventEmitter } from 'events';
import { writeFileSync } from 'fs';
import { request } from 'http';
import { join, posix } from 'path';
import { PassThrough } from 'stream';
import type { openCallHandler as OpenCallHandler } from '../environment/services/call/handler';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import {
  CLOCK_PATH,
  clockVolume,
  codeVolume,
  namedVolume,
  projectCodePath,
  serviceContainer,
} from '../sandbox/launch/service-names';
import { COMPOSE_CONFIG, checkDocker, EGRESS_ADDRESS } from './check-docker.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { approvedRun } from './implement-flow.spec-helpers';
import { BlockAgentRunner } from './result-answer';

/** The library the service's own image installs and preloads, as its compose file sets LD_PRELOAD. */
const PRELOAD = '/usr/lib/faketime/libfaketime.so.1';
/** COMPOSE_CONFIG, with db preloading the library: a clock service is refused without one. */
const DB_COMPOSE = (() => {
  const compose = JSON.parse(COMPOSE_CONFIG) as { services: { db: { environment: Record<string, string> } } };
  compose.services.db.environment.LD_PRELOAD = PRELOAD;
  return JSON.stringify(compose);
})();

// The call handler of the services answers on the loopback address here, to the one caller this machine has.
jest.mock('../environment/services/call/handler', () => {
  const real = jest.requireActual<{ openCallHandler: typeof OpenCallHandler }>('../environment/services/call/handler');
  return {
    ...real,
    openCallHandler: (options: Parameters<typeof OpenCallHandler>[0]) =>
      real.openCallHandler({ ...options, bind: '127.0.0.1', allowFrom: '127.0.0.1' }),
  };
});

const KEY = 'PROJ-512';
const CHECK = 'node check-db.js';
const manifest = {
  '.swarmloop.json': JSON.stringify({
    version: 1,
    image: 'node:22-bookworm',
    checks: [CHECK],
    services: { compose: 'compose.yaml', use: { db: { code: '/var/www', clock: true } } },
  }),
  'compose.yaml': 'services:\n  db:\n    image: postgres:16\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n',
};

/** One call of the project's own harness: posts a JSON body to the call it was given and answers with the JSON it got back. */
function post(target: string, path: string, body: object): Promise<Record<string, unknown>> {
  const [host, port] = target.split(':');
  return new Promise((resolve, reject) => {
    const call = request({ host, port: Number(port), path, method: 'POST' }, (response) => {
      let text = '';
      response.on('data', (chunk: Buffer) => (text += chunk.toString()));
      response.on('end', () => {
        try {
          resolve(JSON.parse(text) as Record<string, unknown>);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    call.on('error', reject);
    call.end(JSON.stringify(body));
  });
}

/** What the command of the check does: runs one command in the service `db`, then restarts it, as a test of the project does. */
async function useDb(target: string): Promise<{ stdout: string; exitCode: number }> {
  const ran = await post(target, '/exec', { service: 'db', args: ['psql', '-c', 'select 1'] });
  const restarted = await post(target, '/restart', { service: 'db' });
  return { stdout: `${String(ran.stdout)}restarted=${String(restarted.restarted)}\n`, exitCode: Number(ran.exitCode) };
}

describe('a check of a project with services runs beside them, calls one, and leaves nothing behind', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  const launches: SandboxLaunch[] = [];
  const doors: { door: string; target: string }[] = [];
  let released = 0;

  afterEach(async () => {
    await flow.close();
  });

  it('passes with the output of the service after a restart, and removes the service, its volumes, the network and the door', async () => {
    const blocks = new BlockAgentRunner();
    const docker = checkDocker(() => 0, { compose: DB_COMPOSE, exec: 'one row\n' });
    const egress = {
      ensure: async () => undefined,
      openServiceDoor: async (door: { door: string; target: string }) => {
        doors.push(door);
        return {
          release: () => {
            released += 1;
          },
        };
      },
    };
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realSteps: ['checks'],
      repoFiles: manifest,
      sandboxCalls: {
        ...docker.calls,
        memoryCap: async () => undefined,
        egress: () => egress,
        spawnDocker: docker.spawnDocker,
        spawn: (launch: SandboxLaunch) => {
          if (launch.project?.shell !== CHECK) return docker.calls.spawn(launch);
          launches.push(launch);
          const child = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            containerName: 'swarmloop-services-check',
          });
          // The agent of implement had its own services and door before the check; the check's is the one opened last.
          useDb(doors.at(-1)?.target ?? '').then(
            (answer) => {
              child.stdout.write(answer.stdout);
              setImmediate(() => child.emit('close', answer.exitCode));
            },
            (error: unknown) => {
              child.stderr.write(`call to db failed: ${String(error)}\n`);
              setImmediate(() => child.emit('close', 1));
            },
          );
          return Promise.resolve(child);
        },
      } as unknown as Record<string, (...args: never[]) => Promise<unknown>>,
    });
    const delegate = blocks.run.bind(blocks);
    jest.spyOn(blocks, 'run').mockImplementation((input) => {
      if (input.step === 'implement') writeFileSync(join(flow.tree, 'invoice.ts'), 'export const invoice = 1;\n');
      return delegate(input);
    });

    await approvedRun(flow, KEY, 'implement');
    await flow.person('resume');

    const run = await flow.app.app.get(RunRepository).findRun(KEY);
    const checks = JSON.parse((await flow.app.app.get(DocumentRepository).latestBody(KEY, 'checks')) ?? '{}') as {
      command: string;
      exitCode: number;
      tail: string;
    };
    expect(checks).toMatchObject({ command: CHECK, exitCode: 0 });
    expect(checks.tail).toContain('one row');
    expect(checks.tail).toContain('restarted=true');
    expect(run?.currentStep).toBe('done');
    expect(launches).toHaveLength(1);
    const network = launches[0]?.network ?? '';
    expect(network).toMatch(new RegExp(`^swarmloop-check-${KEY}-\\d+$`));
    expect(launches[0]?.project?.services?.env).toEqual([
      { name: 'SWARMLOOP_SERVICES_URL', value: `http://${EGRESS_ADDRESS}:9223` },
    ]);
    expect(launches[0]?.project?.services?.volumes).toEqual([
      { volume: codeVolume(network, 'db'), containerPath: projectCodePath('db') },
      { volume: clockVolume(network), containerPath: posix.dirname(CLOCK_PATH) },
    ]);
    expect(doors.at(-1)).toEqual({
      door: EGRESS_ADDRESS,
      target: expect.stringMatching(/^127\.0\.0\.1:\d+$/) as string,
    });
    expect(docker.children.find((args) => args[0] === 'exec')).toEqual([
      'exec',
      '-i',
      serviceContainer(network, 'db'),
      'psql',
      '-c',
      'select 1',
    ]);
    const created =
      docker.ran.find((args) => args[0] === 'create' && args.includes(serviceContainer(network, 'db'))) ?? [];
    expect(created).toEqual(
      expect.arrayContaining([
        '--env',
        `FAKETIME_TIMESTAMP_FILE=${CLOCK_PATH}`,
        `LD_PRELOAD=${PRELOAD}`,
        `type=volume,src=${codeVolume(network, 'db')},dst=/var/www,readonly=false`,
        `type=volume,src=${clockVolume(network)},dst=${posix.dirname(CLOCK_PATH)},readonly=true`,
      ]),
    );
    expect(created.some((arg) => arg.includes('/swarmloop/faketime'))).toBe(false);
    expect(docker.ran).toContainEqual(['restart', serviceContainer(network, 'db')]);
    expect(docker.ran).toContainEqual(['rm', '-f', '-v', serviceContainer(network, 'db')]);
    expect(docker.ran).toContainEqual(['volume', 'rm', codeVolume(network, 'db')]);
    expect(docker.ran).toContainEqual(['volume', 'rm', clockVolume(network)]);
    expect(docker.ran).toContainEqual(['volume', 'rm', namedVolume(network, 'pgdata')]);
    expect(docker.ran).toContainEqual(['network', 'rm', network]);
    expect([...docker.volumes].filter((volume) => volume.startsWith(network))).toEqual([]);
    expect(released).toBe(doors.length);
    await assertInvariants(flow.app);
  });
});
