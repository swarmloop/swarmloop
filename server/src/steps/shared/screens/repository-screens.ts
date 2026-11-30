import { readEnvironmentConfig } from '../../../environment/project/config';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';

/** The environment of a repository and the names of its screen pages, as its committed `.swarmloop.json` gives them. Null when it names no screens. */
export async function repositoryScreens(
  path: string,
): Promise<{ environment: EnvironmentConfig; pages: string[] } | null> {
  const environment = await readEnvironmentConfig(path);
  return environment?.screens ? { environment, pages: environment.screens.pages.map((page) => page.name) } : null;
}
