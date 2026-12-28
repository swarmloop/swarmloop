import { posix } from 'path';
import { ServicesFailed } from '../failed';

export function refuse(service: string, key: string, reason: string): ServicesFailed {
  return new ServicesFailed(`service ${service}: "${key}" ${reason}`, service);
}

/** A path with no trailing slash, normalised, so that two spellings of one path compare equal. */
export function normalPath(path: string): string {
  return posix.normalize(path).replace(/(?<=.)\/$/, '');
}

/** The repository path of a path under /work, or null when it is outside. The read mounts the repository at /work. */
export function repositoryPath(path: string): string | null {
  const normal = normalPath(path);
  if (normal === '/work') {
    return '.';
  }
  return normal.startsWith('/work/') ? normal.slice('/work/'.length) : null;
}
