/** The name of a service in `.swarmloop.json`: a short DNS label, as docker takes it for a network alias. */
export const SERVICE_NAME = /^[a-z][a-z0-9-]{0,30}$/;

/** The prefix of the network of an agent step's services. A check keeps its own check network. */
export const SERVICES_NETWORK_PREFIX = 'swarmloop-services-';

/** The services network of one agent step: its run, its step and a number that tells its attempts apart. */
export function servicesNetworkName(runKey: string, step: string, n: number): string {
  return `${SERVICES_NETWORK_PREFIX}${runKey}-${step}-${n}`;
}

/** True when `name` is a services network of this run and step, whatever its number. */
export function isServicesNetworkOf(name: string, runKey: string, step: string): boolean {
  const prefix = `${SERVICES_NETWORK_PREFIX}${runKey}-${step}-`;
  return name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
}

/** The port of the proxy's door for the call to the services, on the step's or check's network. */
export const SERVICE_DOOR_PORT = 9223;

/** The door file of the call door at a proxy address. */
export function callDoorFile(address: string): string {
  return `call-${address}.json`;
}

/** The env name of the call's URL in the project's container. */
export const SERVICES_URL_ENV = 'SWARMLOOP_SERVICES_URL';

/** The call's URL: the proxy's address on the network, at the call door's port. */
export function servicesUrl(address: string): string {
  return `http://${address}:${SERVICE_DOOR_PORT}`;
}

/** The container of a service on a network N. */
export function serviceContainer(network: string, service: string): string {
  return `${network}-${service}`;
}

/** The volume of a service's throwaway copy on a network N. */
export function codeVolume(network: string, service: string): string {
  return `${network}-code-${service}`;
}

/** The volume of the nth repository-path bind mount of a service on a network N. */
export function repoVolume(network: string, service: string, index: number): string {
  return `${network}-repo-${service}-${index}`;
}

/** The volume of a named compose volume on a network N. */
export function namedVolume(network: string, volume: string): string {
  return `${network}-volume-${volume}`;
}

/** The volume of the clock file on a network N. */
export function clockVolume(network: string): string {
  return `${network}-clock`;
}

/** The label of every container and volume of the services on a network N. */
export const SERVICES_LABEL = 'swarmloop.services';

export function servicesLabel(network: string): string {
  return `${SERVICES_LABEL}=${network}`;
}

/**
 * True when `name` is a volume of the services of a check network or of an agent step's network: a copy of a
 * service's code, the clock, a repository-path volume of a service or a named volume of the compose file.
 */
export function isServicesVolume(name: string): boolean {
  return /^swarmloop-(check|services)-.+-\d+-(code-[a-z][a-z0-9-]{0,30}|clock|repo-[a-z][a-z0-9-]{0,30}-\d+|volume-[A-Za-z0-9][A-Za-z0-9_.-]*)$/.test(
    name,
  );
}

/** Where the project's container sees the copy of a service. */
export function projectCodePath(service: string): string {
  return `/swarmloop/services/${service}`;
}

/** The clock file, in the project's container and in a service that takes it. */
export const CLOCK_PATH = '/swarmloop/clock/now';

/** Where a service sees libfaketime, from a read-only volume. */
export const FAKETIME_LIBRARY = '/swarmloop/faketime/libfaketime.so.1';

/** The text of the clock file for an ISO instant, in libfaketime's absolute form. */
export function clockText(instant: string): string {
  return `@${instant.slice(0, 19).replace('T', ' ')}`;
}
