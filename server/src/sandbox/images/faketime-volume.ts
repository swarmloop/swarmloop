import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { DockerRunner } from '../sandbox.service';
import { imageMissing } from './image-resolver';

const COMPLETE = '.complete';
const PREFIX = 'swarmloop-faketime-';
const LIBRARY_ROOT = '/opt/swarmloop-faketime';
const COPY_TIMEOUT_MS = 5 * 60_000;

/** One volume per service-tools image id: a rebuilt image gets a new volume, so a running service keeps its own. */
function faketimeVolumeName(imageId: string): string {
  const id = imageId.replace(/^sha256:/, '').slice(0, 12);
  if (!/^[0-9a-f]{12}$/.test(id)) {
    throw new SwarmloopError('faketime volume name is not valid');
  }
  return `${PREFIX}${id}`;
}

/**
 * Fills a volume with libfaketime from the service-tools image, once, and returns the volume name.
 * A service mounts the volume read-only at the folder of FAKETIME_LIBRARY (service-names.ts), so a service's image is never changed.
 */
export class FaketimeVolume {
  private ready: Promise<string> | undefined;

  constructor(
    private readonly docker: DockerRunner,
    private readonly image: string,
  ) {}

  ensure(): Promise<string> {
    if (!this.ready) {
      this.ready = this.build().catch((error: unknown) => {
        this.ready = undefined;
        throw error;
      });
    }
    return this.ready;
  }

  private async build(): Promise<string> {
    let imageId: string;
    try {
      imageId = (await this.docker(['image', 'inspect', '--format', '{{.Id}}', this.image])).trim();
    } catch {
      throw imageMissing(this.image);
    }
    const volume = faketimeVolumeName(imageId);
    const mount = `type=volume,src=${volume},dst=/out`;
    const run = (script: string) =>
      this.docker(
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--user',
          '0:0',
          '--mount',
          mount,
          '--entrypoint',
          'sh',
          this.image,
          '-c',
          script,
        ],
        COPY_TIMEOUT_MS,
      );
    await this.docker(['volume', 'create', volume]);
    const complete = (await run(`test -f /out/${COMPLETE} && echo yes || echo no`)).trim() === 'yes';
    if (!complete) {
      await run(
        `[ -f ${LIBRARY_ROOT}/libfaketime.so.1 ] || { echo "${this.image} has no ${LIBRARY_ROOT}/libfaketime.so.1" >&2; exit 2; }; ` +
          `rm -rf /out/* /out/.[!.]* 2>/dev/null; cp -a ${LIBRARY_ROOT}/. /out/ && touch /out/${COMPLETE}`,
      );
    }
    await this.removeOld(volume);
    return volume;
  }

  /** Older volumes. One still mounted by a running service stays; the next call retries. */
  private async removeOld(keep: string): Promise<void> {
    let names: string[] = [];
    try {
      names = (await this.docker(['volume', 'ls', '-q', '--filter', `name=${PREFIX}`]))
        .split('\n')
        .map((name) => name.trim())
        .filter((name) => name.startsWith(PREFIX) && name !== keep);
    } catch {
      return;
    }
    for (const name of names) {
      try {
        await this.docker(['volume', 'rm', name]);
      } catch {
        continue;
      }
    }
  }
}
