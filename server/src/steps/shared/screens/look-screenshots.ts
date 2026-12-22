import { stat } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../../config/env/env';
import { briefFolderPath } from '../../../core/files/brief-folders';
import { checkFilesDir, imagesDir } from '../../../history/files/run-paths';
import { numberedSubfolders, subfolders } from '../../../history/files/subfolders';
import { pageScreenshotName, stateScreenshotName } from './look-files';

type StateLook = Parameters<typeof stateScreenshotName>[0];
type PageSize = Parameters<typeof pageScreenshotName>[0];

const IMAGES_MOUNT = briefFolderPath('images');

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (file) => file.isFile(),
    () => false,
  );
}

/**
 * The agent-side path of a state's screenshot in the newest check-files attempt of the run: the file the browser test
 * saved under any repository and command folder of that attempt, or null when no such file is there.
 */
export async function stateScreenshotPath(config: AppConfig, key: string, look: StateLook): Promise<string | null> {
  const base = checkFilesDir(config, key);
  const attempt = (await numberedSubfolders(base)).at(-1);
  if (!attempt) return null;
  const name = stateScreenshotName(look);
  const attemptFolder = join(base, attempt);
  for (const repo of await subfolders(attemptFolder)) {
    for (const index of await numberedSubfolders(join(attemptFolder, repo))) {
      if (await isFile(join(attemptFolder, repo, index, name)))
        return `${IMAGES_MOUNT}/check-files/${attempt}/${repo}/${index}/${name}`;
    }
  }
  return null;
}

/**
 * The agent-side path of a page's screenshot in the newest checks round of the run, the file `captureScreens` writes at
 * one size in one scheme; null when the newest round has no such file.
 */
export async function pageScreenshotPath(config: AppConfig, key: string, size: PageSize): Promise<string | null> {
  const checks = join(imagesDir(config, key), 'checks');
  const round = (await numberedSubfolders(checks)).at(-1);
  if (!round) return null;
  const name = pageScreenshotName(size);
  return (await isFile(join(checks, round, name))) ? `${IMAGES_MOUNT}/checks/${round}/${name}` : null;
}
