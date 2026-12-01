import { CDP_DOOR_PORT, type Egress } from '../../../sandbox/containers/egress';
import type { CheckNetwork } from '../../../sandbox/containers/check-network';

/** What a use of the endpoint answered, or why there was none. */
type EndpointOutcome<T> = { ok: true; value: T } | { ok: false; log: string };

/**
 * Opens the CDP door of a check network on the egress proxy for the browser at the given address, gives `use` the
 * endpoint a check reaches it at, and releases the door when `use` ends, also when it throws.
 */
export async function withBrowserEndpoint<T>(
  egress: Egress | null,
  network: Pick<CheckNetwork, 'egressAddress'>,
  target: string,
  use: (cdpUrl: string) => Promise<T>,
): Promise<EndpointOutcome<T>> {
  if (!egress) {
    return { ok: false, log: 'browser checks need the egress proxy, and SANDBOX_EGRESS=open turns it off' };
  }
  const door = await network.egressAddress();
  const opened = await egress.openCdpDoor({ door, target });
  try {
    return { ok: true, value: await use(`http://${door}:${CDP_DOOR_PORT}`) };
  } finally {
    opened.release();
  }
}
