import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { SandboxMount } from '../core/files/sandbox-mount';
import { FakeExecChild } from '../environment/services/service-exec.spec-helpers';
import { EGRESS_CONTAINER } from '../sandbox/containers/egress';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import type { SandboxService } from '../sandbox/sandbox.service';

/** What `docker-compose config --format json db` printed for a compose file with one service, `db`, and one named volume. */
export const COMPOSE_CONFIG = JSON.stringify({
  name: 'demo',
  services: {
    db: {
      image: 'postgres:16',
      environment: { POSTGRES_PASSWORD: 'test' },
      volumes: [{ type: 'volume', source: 'pgdata', target: '/var/lib/postgresql/data' }],
    },
  },
  volumes: { pgdata: { name: 'demo_pgdata' } },
});

/** The address the egress proxy has on a check network, and the one every other container has. */
export const EGRESS_ADDRESS = '10.1.0.1';
const CONTAINER_ADDRESS = '10.1.0.5';

/** What the docker children of the services print: compose's answer to the read, and the output of a `docker exec`. */
interface ChildAnswers {
  compose?: string;
  exec?: string;
}

/**
 * A docker that knows every image and runs a container that ends at once with the exit code `exitCodeOf` gives for
 * its launch. It notes every container it was asked for, every docker command (`ran`) and every docker child
 * (`children`). It answers the commands that start and ask after a project's services: a running container, an
 * address on a network, and the volumes it was asked to create.
 */
export function checkDocker(exitCodeOf: (launch: SandboxLaunch) => number, answers: ChildAnswers = {}) {
  const spawned: SandboxLaunch[] = [];
  const ran: string[][] = [];
  const children: string[][] = [];
  const volumes = new Set<string>();
  return {
    spawned,
    ran,
    children,
    volumes,
    /** `SandboxService.spawnDocker`: a child that prints compose's answer to the read, or the output of a `docker exec`. */
    spawnDocker: (args: string[]): ReturnType<SandboxService['spawnDocker']> => {
      children.push(args);
      const child = new FakeExecChild();
      const stdout = args.includes('docker-compose') ? answers.compose : args[0] === 'exec' ? answers.exec : '';
      setImmediate(() => void child.finish({ stdout, code: 0 }));
      return child as unknown as ReturnType<SandboxService['spawnDocker']>;
    },
    calls: {
      run: (args: string[]) => {
        ran.push(args);
        const last = args.at(-1) ?? '';
        if (args[0] === 'inspect' && args[2] === '{{json .State}}')
          return Promise.resolve('{"Status":"running","Running":true}');
        if (args[0] === 'inspect' && args[2]?.includes('.IPAddress'))
          return Promise.resolve(`${last === EGRESS_CONTAINER ? EGRESS_ADDRESS : CONTAINER_ADDRESS}\n`);
        if (args[0] === 'volume' && args[1] === 'create') volumes.add(last);
        if (args[0] === 'volume' && args[1] === 'rm') volumes.delete(last);
        if (args[0] === 'volume' && args[1] === 'ls' && args.includes('-q'))
          return Promise.resolve([...volumes].join('\n'));
        if (args[0] === 'image' && args.includes('{{.Id}}'))
          return Promise.resolve(`sha256:${createHash('sha256').update(last).digest('hex')}\n`);
        if (args[0] === 'image' && args.includes('{{json .Config.Env}}'))
          return Promise.resolve('["PATH=/usr/bin:/bin"]');
        if (args[0] === 'run' && args.includes('-c') && last.includes('certs='))
          return Promise.resolve('certs=no\nv1\n');
        if (args[0] === 'run' && last.startsWith('test -f')) return Promise.resolve('yes\n');
        return Promise.resolve('');
      },
      spawn: (launch: SandboxLaunch) => {
        spawned.push(launch);
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          containerName: 'swarmloop-check-docker',
        });
        setImmediate(() => child.emit('close', exitCodeOf(launch)));
        return Promise.resolve(child);
      },
      stats: () => Promise.resolve({ cpuPercent: 1, rssBytes: 1024 }),
      withDaemonPaths: (mounts: SandboxMount[]) => Promise.resolve(mounts),
    },
  };
}
