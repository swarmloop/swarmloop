import { join } from 'path';
import { RUN_KEY_MAX_LENGTH } from '../errors/pipeline-result';
import { SwarmloopError } from '../errors/swarmloop-error';

/** A run key, chat key or owner key that is safe as one folder name, up to the longest key the key definition takes. */
export const SAFE_KEY = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]{0,${RUN_KEY_MAX_LENGTH - 1}}$`);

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
