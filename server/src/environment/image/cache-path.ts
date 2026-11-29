import { posix } from 'path';

export const CACHE_ROOT = '/home/sandbox/';

export function isCachePath(path: string): boolean {
  return path.startsWith(CACHE_ROOT) && !path.endsWith('/') && posix.normalize(path) === path;
}
