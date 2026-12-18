import { join } from 'path';
import { SwarmloopError } from '../errors/swarmloop-error';

/** A run key or a planner chat key that is safe to use as one folder name. */
export const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Every file a run writes lives in this folder, and nothing else does. */
export function runFolder(root: string, key: string): string {
  if (!SAFE_KEY.test(key)) {
    throw new SwarmloopError('run folder name is invalid');
  }
  return join(root, 'data', 'runs', key);
}

/** The whole logs of a run; mounted read-only into the agents. */
export function runLogsFolder(root: string, key: string): string {
  return join(runFolder(root, key), 'logs');
}

/**
 * The agent homes and the containers' Git metadata of a run: its working state, which a settled run frees at once.
 * Its files and pictures sit beside it.
 */
export function runStateFolder(root: string, key: string): string {
  return join(runFolder(root, key), 'agent-state');
}
