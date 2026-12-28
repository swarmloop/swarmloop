import { readFile } from 'fs/promises';
import { join } from 'path';
import { fromSwarmloop, readEnvironmentConfig, SWARMLOOP_FILE, SwarmloopJsonError } from '../project/config';
import type { EnvironmentConfig } from '../image/manifest-types';
import { committedRegularFile, committedVersions } from '../image/committed-file';

/**
 * Whether the manifest file of the folder may name `screens`. A file that parses and names none is a project without screens,
 * which costs no git read; a file that does not parse may still have screens in its committed versions, so it is read on.
 */
async function mayNameScreens(path: string): Promise<boolean> {
  try {
    const text = await readFile(join(path, SWARMLOOP_FILE), 'utf8');
    return text.includes('"screens"') || !isJson(text);
  } catch {
    return false;
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The newest committed version of the manifest that parses and validates, or null when none does.
 */
async function lastParsingEnvironment(path: string): Promise<EnvironmentConfig | null> {
  for (const commit of await committedVersions(path, SWARMLOOP_FILE)) {
    const environment = parsedOrNull(await committedRegularFile(path, SWARMLOOP_FILE, commit));
    if (environment) {
      return environment;
    }
  }
  return null;
}

function parsedOrNull(text: string | null): EnvironmentConfig | null {
  if (text === null) {
    return null;
  }
  try {
    return fromSwarmloop(text);
  } catch {
    return null;
  }
}

/**
 * The one reader of a repository's screens, for every step: its environment and the names of its screen pages, as the
 * committed `.swarmloop.json` gives them. Null when it names no screens. The file in the folder only says whether the
 * committed manifest is worth reading, so a project without screens runs no git command here and the committed file
 * decides for one that has them. A committed manifest that is not JSON gives the screens of the newest commit whose
 * manifest parses, so a broken file on the branch does not hide the screens the checks and the browser need; with no such
 * commit it names no screens. A broken file must not stop an agent from starting that can repair it; the checks report it.
 */
export async function repositoryScreens(
  path: string,
): Promise<{ environment: EnvironmentConfig; pages: string[] } | null> {
  if (!(await mayNameScreens(path))) {
    return null;
  }
  let environment: EnvironmentConfig | null;
  try {
    environment = await readEnvironmentConfig(path);
  } catch (error) {
    if (!(error instanceof SwarmloopJsonError)) {
      throw error;
    }
    environment = await lastParsingEnvironment(path);
  }
  return environment?.screens ? { environment, pages: environment.screens.pages.map((page) => page.name) } : null;
}
