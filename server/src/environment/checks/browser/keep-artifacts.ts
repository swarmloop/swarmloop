import { briefFolderPath } from '../../../core/files/brief-folders';
import { resolve } from 'path';
import type { AppConfig } from '../../../config/env/env';
import type { RunCheckFileView } from '../../../contract/documents/run-files';
import { keepCheckFiles } from '../../../history/files/run-check-files';
import { DEFAULT_CHECK_ARTIFACTS } from '../../image/manifest-types';
import { inside } from '../../screens/worktree-path';
import type { CheckedRepo } from '../../project/types';

/** Where the run's images folder is mounted for implement. */
const IMAGES_MOUNT = briefFolderPath('images');

interface ArtifactsAt {
  attempt: number;
  repo: string;
  index: number;
  command: string;
}

/** The files block of a failure: the counts, and where implement finds each kept file. Empty when nothing was kept. */
function filesBlock(at: ArtifactsAt, kept: { name: string }[], skipped: number): string {
  if (kept.length === 0) {
    return '';
  }
  const folder = `${IMAGES_MOUNT}/check-files/${at.attempt}/${encodeURIComponent(at.repo)}/${at.index}`;
  return [
    `Files of this check (${kept.length} kept, ${skipped} other files not kept), in the run's images folder, mounted for implement at ${IMAGES_MOUNT}:`,
    ...kept.map((file) => `${folder}/${file.name}`),
  ].join('\n');
}

/** The folder a browser check writes its artifacts to, as the turn on it is keyed: its path under the repository. */
export function artifactsPath(mount: CheckedRepo['mount'], artifacts: string | undefined): string {
  return resolve(mount.hostPath, artifacts ?? DEFAULT_CHECK_ARTIFACTS);
}

/**
 * Moves the files a browser check wrote into its artifacts folder into the run, and returns the kept files and the text block
 * that names them for a failure. The folder is the check's `artifacts`, or the default one, under its repository; a folder that
 * is missing or leads out of the worktree keeps nothing.
 */
export async function keepArtifacts(
  config: AppConfig,
  key: string,
  mount: CheckedRepo['mount'],
  artifacts: string | undefined,
  at: ArtifactsAt,
): Promise<{ kept: RunCheckFileView[]; block: string }> {
  const folder = inside(mount.hostPath, artifacts ?? DEFAULT_CHECK_ARTIFACTS);
  if (folder === null) {
    return { kept: [], block: '' };
  }
  const { kept, skipped } = await keepCheckFiles(config, key, at, folder);
  return { kept, block: filesBlock(at, kept, skipped) };
}
