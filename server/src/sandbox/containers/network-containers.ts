import type { DockerRunner } from './run-containers';

interface NetworkContainer {
  Name?: string;
  IPv4Address?: string;
}

/** The containers on a docker network by id, or undefined when the network is not there (a server outside compose). */
export async function networkContainers(
  docker: DockerRunner,
  network: string,
): Promise<Record<string, NetworkContainer> | undefined> {
  let raw: string;
  try {
    raw = await docker(['network', 'inspect', '--format', '{{json .Containers}}', network]);
  } catch {
    return undefined;
  }
  return (JSON.parse(raw.trim() || '{}') ?? {}) as Record<string, NetworkContainer>;
}
