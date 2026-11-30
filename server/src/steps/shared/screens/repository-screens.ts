import { readFile } from 'fs/promises';
import { join } from 'path';
import { readEnvironmentConfig, SWARMLOOP_FILE } from '../../../environment/project/config';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';

/** Whether the manifest file of the folder names `screens` at all. A project that does not costs no git read. */
async function mentionsScreens(path: string): Promise<boolean> {
  try {
    return (await readFile(join(path, SWARMLOOP_FILE), 'utf8')).includes('"screens"');
  } catch {
    return false;
  }
}

/**
 * The one reader of a repository's screens, for every step: its environment and the names of its screen pages, as the
 * committed `.swarmloop.json` gives them. Null when it names no screens. The file in the folder only says whether the
 * committed manifest is worth reading, so a project without screens runs no git command here and the committed file
 * decides for one that has them.
 */
export async function repositoryScreens(
  path: string,
): Promise<{ environment: EnvironmentConfig; pages: string[] } | null> {
  if (!(await mentionsScreens(path))) {
    return null;
  }
  const environment = await readEnvironmentConfig(path);
  return environment?.screens ? { environment, pages: environment.screens.pages.map((page) => page.name) } : null;
}
