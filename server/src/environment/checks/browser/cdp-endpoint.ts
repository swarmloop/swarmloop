import { CDP_DOOR_PORT } from '../../../sandbox/containers/egress';
import type { CheckNetwork } from '../../../sandbox/containers/check-network';

/**
 * Opens the CDP door of a check network on the egress proxy for the browser at the given address, gives `use` the
 * endpoint a check reaches it at, and releases the door when `use` ends, also when it throws.
 */
export async function withBrowserEndpoint<T>(
  network: Pick<CheckNetwork, 'egress' | 'egressAddress'>,
  target: string,
  use: (cdpUrl: string) => Promise<T>,
): Promise<T> {
  const door = await network.egressAddress();
  const opened = await network.egress.openCdpDoor({ door, target });
  try {
    return await use(`http://${door}:${CDP_DOOR_PORT}`);
  } finally {
    opened.release();
  }
}
