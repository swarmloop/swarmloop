import { existsSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';

const DATABASE = 'swarmloop.sqlite';

/**
 * Stops the server before it creates an empty database in the data volume while the data folder of the host still
 * holds the old one. The old folder is mounted read-only at host-data only by compose.yml; without it, as outside
 * compose and in tests, nothing is checked. A sync stat is fine here: it runs once at start-up.
 */
export function assertDataMoved(root: string): void {
  if (existsSync(join(root, 'data', DATABASE)) || !existsSync(join(root, 'host-data', DATABASE))) {
    return;
  }
  throw new SwarmloopError(
    'The data volume is empty, but the data folder of the host still holds the swarmloop database. ' +
      'Stop swarmloop and move it once: run scripts/move-to-volumes.sh in a clone, or the release-folder command in the ' +
      "'Move an existing install into the volumes' section of docs/getting-started.md. The server starts after the move.",
    { category: 'environment' },
  );
}
