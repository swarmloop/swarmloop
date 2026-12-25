import { briefFolderPath } from '../../../core/files/brief-folders';
import { resolve } from 'path';
import type { AppConfig } from '../../../config/env/env';
import type { RunCheckFileView } from '../../../contract/documents/run-files';
import { keepCheckFiles } from '../../../history/files/run-check-files';
import { DEFAULT_CHECK_ARTIFACTS, type CheckEntry } from '../../image/manifest-types';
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

/**
 * The folder a check leaves its files in: the `artifacts` it names, else the default folder for a browser check, else none.
 * A check that names none and is no browser check keeps nothing, so checks that share the default folder never take turns on it.
 */
export function keptFolderOf(entry: CheckEntry | undefined): string | undefined {
  if (typeof entry !== 'object') return undefined;
  return entry.artifacts ?? (entry.browser === true ? DEFAULT_CHECK_ARTIFACTS : undefined);
}

/** A check's kept folder, as the turn on it is keyed: its path under the repository. */
export function artifactsPath(mount: CheckedRepo['mount'], folder: string): string {
  return resolve(mount.hostPath, folder);
}

/**
 * Moves the files a check wrote into its kept folder into the run, and returns the kept files and the text block
 * that names them for a failure. The folder is under its repository; one that is missing or leads out of the worktree keeps nothing.
 */
export async function keepArtifacts(
  config: AppConfig,
  key: string,
  mount: CheckedRepo['mount'],
  artifacts: string,
  at: ArtifactsAt,
): Promise<{ kept: RunCheckFileView[]; block: string }> {
  const folder = inside(mount.hostPath, artifacts);
  if (folder === null) {
    return { kept: [], block: '' };
  }
  const { kept, skipped } = await keepCheckFiles(config, key, at, folder);
  return { kept, block: filesBlock(at, kept, skipped) };
}
