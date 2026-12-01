import { hostRefusal } from '../../sandbox/launch/hosts';

/** The hosts of `screens.hosts` that PROJECT_HOSTS_ALLOW and the host rules let a page reach, and the log of the rest. */
export function leaseHosts(
  hosts: string[] | undefined,
  origins: readonly string[],
): { allowed: string[]; refused: string[] } {
  const allowed: string[] = [];
  const refused: string[] = [];
  for (const host of hosts ?? []) {
    const reason = hostRefusal(host, 'agent', origins);
    if (reason === null) {
      allowed.push(host);
    } else {
      refused.push(`refused host ${host}: it ${reason}`);
    }
  }
  return { allowed, refused };
}
