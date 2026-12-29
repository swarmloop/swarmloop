import { realpathSync } from 'fs';
import { resolve } from 'path';
import { KeyedQueue } from '../core/runtime/concurrency/keyed-queue';

/** One queue for every worktree, keyed by its real path. */
const queue = new KeyedQueue({ owner: 'WorktreeLock', reentrant: true, ownedByProcess: true });

function keyOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Runs `fn` as the only writer of one worktree, first come first served. A call made inside a held
 * section on the same worktree runs at once. Rule for every user: a held section never awaits work
 * that runs in another async context on the same worktree, and never holds an agent launch.
 */
export function withWorktree<T>(path: string, fn: () => Promise<T>): Promise<T> {
  return queue.run(keyOf(path), fn);
}

/** Runs `fn` holding every path, taken in sorted order so that two callers cannot wait on each other. */
export function withWorktrees<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const keys = [...new Set(paths.map(keyOf))].sort();
  return keys.reduceRight<() => Promise<T>>((inner, key) => () => queue.run(key, inner), fn)();
}
