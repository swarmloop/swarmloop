import { Logger } from '@nestjs/common';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { clockText, clockVolume, servicesLabel } from '../launch/service-names';
import type { DockerRunner } from '../sandbox.service';

const FILL_TIMEOUT_MS = 5 * 60_000;
const STDERR_TAIL_CHARS = 2000;

function fillContainer(volume: string): string {
  return `${volume}-fill`;
}

/** What fillFromTar needs of a docker child: SandboxService.spawnDocker's child has all of it. */
export interface VolumeFillChild {
  stdin: Writable | null;
  stderr: Readable | null;
  kill(): unknown;
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
}

interface ServiceVolumesDeps {
  docker: DockerRunner;
  spawn: (args: string[]) => VolumeFillChild;
  /** The service-tools image: it fills the clock volume and extracts a tar. */
  toolsImage: string;
}

/**
 * The volumes of a step's or check's services, all new for the network they are made for and labelled with it,
 * so removeVolumes takes exactly those away. Every copy is readable and writable by all: a service often runs as
 * root with workers of another user, and the sandbox user edits the copy.
 */
export class ServiceVolumes {
  private readonly logger = new Logger(ServiceVolumes.name);

  constructor(private readonly deps: ServiceVolumesDeps) {}

  /** A new, empty, labelled volume. */
  async createNamed(network: string, volume: string): Promise<void> {
    await this.docker(`volume ${volume}`, ['volume', 'create', '--label', servicesLabel(network), volume]);
  }

  /** A new volume holding a copy of `codePath` of the service image. */
  async createCopy(network: string, volume: string, image: string, codePath: string): Promise<void> {
    await this.createNamed(network, volume);
    await this.docker(
      `volume ${volume}`,
      this.fillArgs(network, volume, image, 'cp -a "$1"/. /out/ && chmod -R a+rwX /out', codePath),
      FILL_TIMEOUT_MS,
    );
  }

  /** A new volume with the clock file `now` at `now`, in libfaketime's absolute form. */
  async createClock(network: string, now: string): Promise<void> {
    const volume = clockVolume(network);
    await this.createNamed(network, volume);
    await this.docker(
      `volume ${volume}`,
      this.fillArgs(
        network,
        volume,
        this.deps.toolsImage,
        'printf "%s\\n" "$1" > /out/now && chmod 666 /out/now && chmod 777 /out',
        clockText(now),
      ),
      FILL_TIMEOUT_MS,
    );
  }

  /** A new volume that holds the files of a tar stream, such as a repository path at the commit under test. */
  async fillFromTar(network: string, volume: string, tar: Readable): Promise<void> {
    await this.createNamed(network, volume);
    const child = this.deps.spawn([
      'run',
      '--rm',
      '-i',
      '--name',
      fillContainer(volume),
      '--label',
      servicesLabel(network),
      ...this.fillSettings(volume),
      this.deps.toolsImage,
      '-c',
      'tar -x -C /out && chmod -R a+rwX /out',
    ]);
    const stdin = child.stdin;
    if (!stdin) {
      throw this.failure(`volume ${volume}`, 'the fill container has no input');
    }
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    const piped = pipeline(tar, stdin).then(
      () => undefined,
      (error: unknown) => error,
    );
    const code = await this.exitOf(volume, child);
    if (code !== 0) {
      throw this.failure(`volume ${volume}`, `the fill ended with exit code ${code ?? 'none'}`, stderr);
    }
    const pipeError = await piped;
    if (pipeError) {
      throw this.failure(
        `volume ${volume}`,
        `the tar stream failed: ${pipeError instanceof Error ? pipeError.message : 'unknown'}`,
      );
    }
  }

  /** Removes every volume of the network's services. A volume that stays (in use) is returned, never thrown. */
  async removeVolumes(network: string): Promise<string[]> {
    const listed = await this.docker(`volumes of ${network}`, [
      'volume',
      'ls',
      '-q',
      '--filter',
      `label=${servicesLabel(network)}`,
    ]);
    const left: string[] = [];
    for (const name of listed.split('\n').map((line) => line.trim())) {
      if (!name) {
        continue;
      }
      try {
        await this.deps.docker(['volume', 'rm', name]);
      } catch {
        left.push(name);
      }
    }
    return left;
  }

  private fillSettings(volume: string): string[] {
    return [
      '--network',
      'none',
      '--user',
      '0:0',
      '--mount',
      `type=volume,src=${volume},dst=/out`,
      '--entrypoint',
      'sh',
    ];
  }

  private fillArgs(network: string, volume: string, image: string, script: string, argument: string): string[] {
    return [
      'run',
      '--rm',
      '--label',
      servicesLabel(network),
      ...this.fillSettings(volume),
      image,
      '-c',
      script,
      'sh',
      argument,
    ];
  }

  /**
   * The exit code of the child. At the limit the docker client is killed and the fill container is removed, so it
   * does not keep the volume in use, and the call rejects: a stuck fill never hangs.
   */
  private exitOf(volume: string, child: VolumeFillChild): Promise<number | null> {
    return new Promise((resolve, reject) => {
      let stopped = false;
      const timer = setTimeout(() => {
        stopped = true;
        child.kill();
        const timedOut = this.failure(
          `volume ${volume}`,
          `the fill did not end within ${FILL_TIMEOUT_MS / 60_000} minutes and was stopped`,
        );
        this.deps.docker(['rm', '-f', fillContainer(volume)]).then(
          () => reject(timedOut),
          () => reject(timedOut),
        );
      }, FILL_TIMEOUT_MS);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(this.failure(`volume ${volume}`, error.message));
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (!stopped) {
          resolve(code);
        }
      });
    });
  }

  private async docker(subject: string, args: string[], timeoutMs?: number): Promise<string> {
    try {
      return await this.deps.docker(args, timeoutMs);
    } catch (error) {
      throw this.failure(subject, error instanceof Error ? error.message : 'docker failed');
    }
  }

  private failure(subject: string, reason: string, stderr = ''): SwarmloopError {
    const text = stderr.trim();
    const tail = text.slice(-STDERR_TAIL_CHARS);
    const cut = text.length - tail.length;
    if (cut > 0) {
      this.logger.warn(`${subject}: stderr of the fill container, whole:\n${text}`);
    }
    const note = cut > 0 ? `\n[${cut} characters of stderr left out; the whole is in the server log]` : '';
    return new SwarmloopError(`${subject}: ${reason}${tail ? `:\n${tail}` : ''}${note}`, {
      category: 'environment',
    });
  }
}
