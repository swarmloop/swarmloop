import type { Readable } from 'node:stream';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { TailKeeper } from '../../core/output/run-logs';
import { clockText, clockVolume, servicesLabel } from '../launch/service-names';
import type { DockerRunner } from '../sandbox.service';
import { feedTar, TarFeedTimeout, type TarChild } from './tar-feed';

const FILL_TIMEOUT_MS = 5 * 60_000;

function fillContainer(volume: string): string {
  return `${volume}-fill`;
}

interface ServiceVolumesDeps {
  docker: DockerRunner;
  spawn: (args: string[]) => TarChild;
  /** The service-tools image: it fills the clock volume and extracts a tar. */
  toolsImage: string;
  /** Keeps the tail of the error output of a fill: the whole of a long one goes to a run log file. */
  keep: TailKeeper;
  /** The run's halt: an abort ends the creates and the fills with its reason. Removals never take it. */
  signal?: AbortSignal;
}

/**
 * The volumes of a step's or check's services, all new for the network they are made for and labelled with it,
 * so removeVolumes takes exactly those away. Every copy is readable and writable by all: a service often runs as
 * root with workers of another user, and the sandbox user edits the copy.
 */
export class ServiceVolumes {
  constructor(private readonly deps: ServiceVolumesDeps) {}

  /** A new, empty, labelled volume. */
  async createNamed(network: string, volume: string): Promise<void> {
    await this.docker(
      `volume ${volume}`,
      ['volume', 'create', '--label', servicesLabel(network), volume],
      undefined,
      true,
    );
  }

  /** A new volume holding a copy of `codePath` of the service image. */
  async createCopy(network: string, volume: string, image: string, codePath: string): Promise<void> {
    await this.createNamed(network, volume);
    await this.fill(
      volume,
      this.fillArgs(network, volume, image, 'cp -a "$1"/. /out/ && chmod -R a+rwX /out', codePath),
    );
  }

  /** A new volume with the clock file `now` at `now`, in libfaketime's absolute form. */
  async createClock(network: string, now: string): Promise<void> {
    const volume = clockVolume(network);
    await this.createNamed(network, volume);
    await this.fill(
      volume,
      this.fillArgs(
        network,
        volume,
        this.deps.toolsImage,
        'printf "%s\\n" "$1" > /out/now && chmod 666 /out/now && chmod 777 /out',
        clockText(now),
      ),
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
    const fed = await feedTar(
      child,
      tar,
      FILL_TIMEOUT_MS,
      () => this.deps.docker(['rm', '-f', '-v', fillContainer(volume)]),
      this.deps.signal,
    ).catch(async (error: unknown) => {
      if (error instanceof TarFeedTimeout) {
        throw await this.failure(
          `volume ${volume}`,
          `the fill did not end within ${FILL_TIMEOUT_MS / 60_000} minutes and was stopped`,
        );
      }
      throw await this.failure(`volume ${volume}`, error instanceof Error ? error.message : String(error));
    });
    if (fed.code !== 0) {
      throw await this.failure(`volume ${volume}`, `the fill ended with exit code ${fed.code ?? 'none'}`, fed.stderr);
    }
    if (fed.pipeError) {
      throw await this.failure(`volume ${volume}`, `the tar stream failed: ${fed.pipeError.message}`);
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

  /**
   * Runs a fill of `volume` in its named container. A halt or a failure removes that container first, without the
   * signal: the docker client is killed, but the container it started can keep running and hold the volume.
   */
  private async fill(volume: string, args: string[]): Promise<void> {
    try {
      await this.docker(`volume ${volume}`, args, FILL_TIMEOUT_MS, true);
    } catch (error) {
      await this.deps.docker(['rm', '-f', '-v', fillContainer(volume)]).catch(() => '');
      throw error;
    }
  }

  private fillArgs(network: string, volume: string, image: string, script: string, argument: string): string[] {
    return [
      'run',
      '--rm',
      '--name',
      fillContainer(volume),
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

  /** A docker call of a volume. The creates and fills pass the run's halt; the listing and removal never do. */
  private async docker(subject: string, args: string[], timeoutMs?: number, halted = false): Promise<string> {
    try {
      return await this.deps.docker(args, timeoutMs, halted ? this.deps.signal : undefined);
    } catch (error) {
      throw await this.failure(subject, error instanceof Error ? error.message : 'docker failed');
    }
  }

  private async failure(subject: string, reason: string, stderr = ''): Promise<SwarmloopError> {
    const tail = await this.deps.keep(subject, stderr.trim());
    return new SwarmloopError(`${subject}: ${reason}${tail ? `:\n${tail}` : ''}`, { category: 'environment' });
  }
}
