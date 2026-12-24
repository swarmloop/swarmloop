import { join } from 'path';
import { briefFolderPath } from '../../../core/files/brief-folders';
import { fileRoute, type RunImageView } from '../../../contract/documents/run-files';

const IMAGES_MOUNT = briefFolderPath('images');

/** The part of a run image's path under the run's images folder, as the agent sees it: `plan/7/overview-20x10-light.png`. */
export function imageRelativePath(key: string, image: RunImageView): string {
  return decodeURIComponent(image.path.slice(fileRoute(key, 'images', '').length));
}

/** The path an agent sees a run image at, from its path under the run's images folder. */
export function agentImagePath(relative: string): string {
  return join(IMAGES_MOUNT, relative);
}
