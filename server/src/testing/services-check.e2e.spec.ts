import 'reflect-metadata';
import { EventEmitter } from 'events';
import { writeFileSync } from 'fs';
import { request } from 'http';
import { join } from 'path';
import { PassThrough } from 'stream';
import type { openCallHandler as OpenCallHandler } from '../environment/services/call-handler';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import { namedVolume, serviceContainer } from '../sandbox/launch/service-names';
import { COMPOSE_CONFIG, checkDocker, EGRESS_ADDRESS } from './check-docker.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { approvedRun } from './implement-flow.spec-helpers';
import { BlockAgentRunner } from './result-answer';

// The call handler of the services answers on the loopback address here, to the one caller this machine has.
jest.mock('../environment/services/call-handler', () => {
  const real = jest.requireActual<{ openCallHandler: typeof OpenCallHandler }>('../environment/services/call-handler');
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
    services: { compose: 'compose.yaml', use: { db: {} } },
  }),
  'compose.yaml': 'services:\n  db:\n    image: postgres:16\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n',
};

/** What the command of the check does: posts one command for the service `db` to the call it was given, as the project's own harness does. */
function callDb(target: string): Promise<{ stdout: string; exitCode: number }> {
  const [host, port] = target.split(':');
  const body = JSON.stringify({ service: 'db', args: ['psql', '-c', 'select 1'] });
  return new Promise((resolve, reject) => {
    const call = request({ host, port: Number(port), path: '/exec', method: 'POST' }, (response) => {
      let text = '';
      response.on('data', (chunk: Buffer) => (text += chunk.toString()));
      response.on('end', () => {
        try {
          resolve(JSON.parse(text) as { stdout: string; exitCode: number });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    call.on('error', reject);
    call.end(body);
  });
}

describe('a check of a project with services runs beside them, calls one, and leaves nothing behind', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  const launches: SandboxLaunch[] = [];
  const doors: { door: string; target: string }[] = [];
  let released = 0;

  afterEach(async () => {
    await flow.close();
  });

  it('passes with the output of the service, and removes the service, its volume, the network and the door', async () => {
    const blocks = new BlockAgentRunner();
    const docker = checkDocker(() => 0, { compose: COMPOSE_CONFIG, exec: 'one row\n' });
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
          callDb(doors.at(-1)?.target ?? '').then(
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
    expect(run?.currentStep).toBe('done');
    expect(launches).toHaveLength(1);
    const network = launches[0]?.network ?? '';
    expect(network).toMatch(new RegExp(`^swarmloop-check-${KEY}-\\d+$`));
    expect(launches[0]?.project?.services?.env).toEqual([
      { name: 'SWARMLOOP_SERVICES_URL', value: `http://${EGRESS_ADDRESS}:9223` },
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
    expect(docker.ran).toContainEqual(['rm', '-f', serviceContainer(network, 'db')]);
    expect(docker.ran).toContainEqual(['volume', 'rm', namedVolume(network, 'pgdata')]);
    expect(docker.ran).toContainEqual(['network', 'rm', network]);
    expect(docker.volumes.size).toBe(0);
    expect(released).toBe(doors.length);
    await assertInvariants(flow.app);
  });
});
