import { posix } from 'path';
import { isSafeVolumeMount } from '../../../sandbox/launch/args';
import { CLOCK_PATH, SERVICE_NAME } from '../../../sandbox/launch/service-names';
import type { ServicePlan } from '../../../sandbox/launch/service-args';
import type { ServiceUse } from '../../project/types';
import { ServicesFailed } from '../failed';
import { BUILD_KEYS, SERVICE_KEYS, unsupportedKey } from './keys';

/** A mount of a service as `docker-compose config --format json` prints it. */
interface ComposeVolume {
  type: string;
  source?: string;
  target: string;
  read_only?: boolean;
}

/** A secret or config a service uses: a name, or the object with its source and target. */
type ComposeFileRef = string | { source: string; target?: string };

/** The keys of one service of compose's JSON that the plan reads. compose/keys.ts classifies every other key. */
export interface ComposeService {
  image?: string;
  build?: { context: string; dockerfile?: string };
  environment?: Record<string, string | null>;
  command?: string[];
  entrypoint?: string[];
  user?: string;
  working_dir?: string;
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: {
    disable?: boolean;
    test?: string[];
    interval?: string;
    timeout?: string;
    retries?: number;
    start_period?: string;
    start_interval?: string;
  };
  ports?: { target: number; published?: string; protocol?: string }[];
  expose?: (string | number)[];
  volumes?: ComposeVolume[];
  secrets?: ComposeFileRef[];
  configs?: ComposeFileRef[];
  tmpfs?: string | string[];
  shm_size?: string | number;
  init?: boolean;
  ulimits?: Record<string, number | { soft?: number; hard?: number }>;
  platform?: string;
  hostname?: string;
  privileged?: boolean;
  cap_add?: string[];
  devices?: unknown[];
  network_mode?: string;
  pid?: string;
  ipc?: string;
}

/** The resolved compose project: its services, and the files its top-level secrets and configs name. */
export interface ComposeProject {
  services: Record<string, ComposeService>;
  secrets?: Record<string, { file?: string }>;
  configs?: Record<string, { file?: string }>;
}

type Plan = ServicePlan;
type Condition = Plan['dependsOn'][number]['condition'];
type RuntimeOptions = Pick<Plan, 'tmpfs' | 'shmSize' | 'init' | 'ulimits' | 'platform' | 'hostname'>;

const CONDITIONS: string[] = ['service_started', 'service_healthy', 'service_completed_successfully'];

function refuse(service: string, key: string, reason: string): ServicesFailed {
  return new ServicesFailed(`service ${service}: "${key}" ${reason}`);
}

/** A path with no trailing slash, normalised, so that two spellings of one path compare equal. */
function normalPath(path: string): string {
  return posix.normalize(path).replace(/(?<=.)\/$/, '');
}

/** The repository path of a path under /work, or null when it is outside. The read mounts the repository at /work. */
function repositoryPath(path: string): string | null {
  const normal = normalPath(path);
  if (normal === '/work') {
    return '.';
  }
  return normal.startsWith('/work/') ? normal.slice('/work/'.length) : null;
}

function isSocket(path: string): boolean {
  return posix.basename(path) === 'docker.sock';
}

/** Compose keys that give a service more power than a service has: each is refused. */
function refusePowers(name: string, service: ComposeService): void {
  const powers: [string, boolean][] = [
    ['privileged', service.privileged === true],
    ['cap_add', (service.cap_add ?? []).length > 0],
    ['devices', (service.devices ?? []).length > 0],
    ['network_mode', service.network_mode !== undefined],
    ['pid', service.pid !== undefined],
    ['ipc', service.ipc !== undefined],
  ];
  const [key] = powers.find(([, present]) => present) ?? [];
  if (key !== undefined) {
    throw refuse(name, key, 'is not allowed: a service runs with no added power');
  }
}

/** A key with a value that the classification does not take is refused by name: the service's, then its build's. */
function refuseUnsupported(name: string, service: ComposeService): void {
  const key = unsupportedKey(service, SERVICE_KEYS);
  if (key !== undefined) {
    throw refuse(name, key, 'is not supported');
  }
  const buildKey = service.build === undefined ? undefined : unsupportedKey(service.build, BUILD_KEYS);
  if (buildKey !== undefined) {
    throw refuse(name, `build.${buildKey}`, 'is not supported');
  }
}

function sourceOf(name: string, service: ComposeService, extra: ServiceUse): Plan['source'] {
  if (service.build) {
    const context = repositoryPath(service.build.context);
    if (context === null) {
      throw refuse(name, 'build', 'has a context that is not inside the repository');
    }
    const dockerfile = service.build.dockerfile ?? 'Dockerfile';
    const file = posix.isAbsolute(dockerfile) ? repositoryPath(dockerfile) : posix.join(context, dockerfile);
    if (file === null || file === '..' || file.startsWith('../')) {
      throw refuse(name, 'build', 'has a Dockerfile that is not inside the repository');
    }
    const pinned = extra.repository !== undefined && extra.commit !== undefined;
    return {
      build: { context, dockerfile: file, ...(pinned ? { repository: extra.repository, commit: extra.commit } : {}) },
    };
  }
  if (service.image === undefined) {
    throw refuse(name, 'image', 'is missing: a service needs an image or a build');
  }
  if (extra.repository !== undefined) {
    throw refuse(name, `use.${name}.repository`, 'is only for a service that builds');
  }
  return { image: service.image };
}

function dependsOn(name: string, service: ComposeService): Plan['dependsOn'] {
  return Object.entries(service.depends_on ?? {}).map(([other, entry]) => {
    const condition = entry.condition ?? 'service_started';
    if (!CONDITIONS.includes(condition)) {
      throw refuse(name, 'depends_on', `names the condition ${condition} of ${other}, which is not supported`);
    }
    return { service: other, condition: condition as Condition };
  });
}

function healthcheckOf(service: ComposeService): Plan['healthcheck'] {
  const check = service.healthcheck;
  if (!check) {
    return undefined;
  }
  if (check.disable === true || check.test?.[0] === 'NONE') {
    return { disabled: true };
  }
  if (!check.test || check.test.length === 0) {
    return undefined;
  }
  return {
    test: check.test,
    ...(check.interval === undefined ? {} : { interval: check.interval }),
    ...(check.timeout === undefined ? {} : { timeout: check.timeout }),
    ...(check.retries === undefined ? {} : { retries: check.retries }),
    ...(check.start_period === undefined ? {} : { startPeriod: check.start_period }),
    ...(check.start_interval === undefined ? {} : { startInterval: check.start_interval }),
  };
}

/** Ready is the healthcheck, else the first container port, else running and not exited. */
function readinessOf(service: ComposeService, healthcheck: Plan['healthcheck']): Plan['ready'] {
  if (healthcheck && !('disabled' in healthcheck)) {
    return { kind: 'healthy' };
  }
  const published = (service.ports ?? []).find((port) => (port.protocol ?? 'tcp') === 'tcp');
  const exposed = Number.parseInt(
    String((service.expose ?? []).find((port) => !/\/(udp|sctp)$/.test(String(port))) ?? ''),
    10,
  );
  if (published) {
    return { kind: 'port', port: published.target };
  }
  return Number.isInteger(exposed) ? { kind: 'port', port: exposed } : { kind: 'running' };
}

interface Mounts {
  repoMounts: Plan['repoMounts'];
  namedVolumes: Plan['namedVolumes'];
}

function assertMountTarget(name: string, key: string, target: string): void {
  if (isSocket(target) || !isSafeVolumeMount('volume', target)) {
    throw refuse(name, key, `has the mount target ${target}, which is not allowed`);
  }
}

/** The paths the server mounts into a service: the clock directory when it takes the clock, and its code path. */
function serverPathsOf(extra: ServiceUse): string[] {
  return [...(extra.clock ? [posix.dirname(CLOCK_PATH)] : []), ...(extra.code === undefined ? [] : [extra.code])];
}

/** Whether a mount target is one of the server's paths or inside one, so a sibling such as `<code>-data` is not. */
function isAtServerPath(target: string, served: string[]): boolean {
  const at = normalPath(target);
  return served.some((path) => {
    const root = normalPath(path);
    return at === root || at.startsWith(root === '/' ? '/' : `${root}/`);
  });
}

/** A bind exactly at the code path is the repository folder that fills the copy, so it stays. */
function fillsCode(volume: ComposeVolume, code: string | undefined): boolean {
  return volume.type === 'bind' && code !== undefined && normalPath(volume.target) === normalPath(code);
}

function volumesOf(name: string, service: ComposeService, extra: ServiceUse): Mounts {
  const served = serverPathsOf(extra);
  const mounts: Mounts = { repoMounts: [], namedVolumes: [] };
  (service.volumes ?? []).forEach((volume, index) => {
    if (isAtServerPath(volume.target, served) && !fillsCode(volume, extra.code)) {
      return;
    }
    const readonly = volume.read_only === true;
    assertMountTarget(name, 'volumes', volume.target);
    if (volume.type === 'bind') {
      const source = volume.source ?? '';
      const path = isSocket(source) ? null : repositoryPath(source);
      if (path === null) {
        throw refuse(name, 'volumes', `binds ${source}, which is not a path inside the repository`);
      }
      mounts.repoMounts.push({ path, target: normalPath(volume.target), readonly });
    } else if (volume.type === 'volume') {
      const volumeName = volume.source ?? `anon-${name}-${index}`;
      if (!isSafeVolumeMount(volumeName, '/')) {
        throw refuse(name, 'volumes', `names the volume ${volumeName}, which is not allowed`);
      }
      mounts.namedVolumes.push({ name: volumeName, target: volume.target, readonly });
    } else {
      throw refuse(name, 'volumes', `has a mount of type ${volume.type}, which is not allowed`);
    }
  });
  return mounts;
}

/** An in-repository secret or config, as a read-only repository mount at its target; one at a server path is left out. */
function fileMounts(
  name: string,
  key: 'secrets' | 'configs',
  service: ComposeService,
  files: Record<string, { file?: string }> | undefined,
  served: string[],
): Plan['repoMounts'] {
  return (service[key] ?? []).flatMap((ref) => {
    const { source, target } = typeof ref === 'string' ? { source: ref, target: undefined } : ref;
    const base = key === 'secrets' ? '/run/secrets' : '';
    const at = target === undefined ? `${base}/${source}` : posix.resolve(base || '/', target);
    if (isAtServerPath(at, served)) {
      return [];
    }
    const path = files?.[source]?.file === undefined ? null : repositoryPath(files[source].file);
    if (path === null) {
      throw refuse(name, key, `names ${source}, which is not a file inside the repository`);
    }
    assertMountTarget(name, key, at);
    return [{ path, target: at, readonly: true }];
  });
}

function isSet<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

/** The tmpfs entries, one or a list, each `path[:options]`; an entry at a server path is left out, as a mount is. */
function tmpfsOf(name: string, tmpfs: string | string[], extra: ServiceUse): string[] {
  const served = serverPathsOf(extra);
  return [tmpfs].flat().filter((entry) => {
    const [target = ''] = entry.split(':');
    if (isAtServerPath(target, served)) {
      return false;
    }
    assertMountTarget(name, 'tmpfs', target);
    return true;
  });
}

/** A number sets both limits of a ulimit; a soft and hard pair sets each, and a limit compose leaves out is zero. */
function ulimitsOf(ulimits: NonNullable<ComposeService['ulimits']>): NonNullable<Plan['ulimits']> {
  return Object.entries(ulimits).map(([name, limit]) =>
    typeof limit === 'number'
      ? { name, soft: limit, hard: limit }
      : { name, soft: limit.soft ?? 0, hard: limit.hard ?? 0 },
  );
}

/** The keys that map to a plain docker flag and give a service no power. A key that is not set gives nothing. */
function runtimeOptionsOf(name: string, service: ComposeService, extra: ServiceUse): RuntimeOptions {
  const { tmpfs, shm_size, init, ulimits, platform, hostname } = service;
  return {
    ...(isSet(tmpfs) ? { tmpfs: tmpfsOf(name, tmpfs, extra) } : {}),
    ...(isSet(shm_size) ? { shmSize: String(shm_size) } : {}),
    ...(init === true ? { init: true as const } : {}),
    ...(isSet(ulimits) ? { ulimits: ulimitsOf(ulimits) } : {}),
    ...(isSet(platform) ? { platform } : {}),
    ...(isSet(hostname) ? { hostname } : {}),
  };
}

function environmentOf(service: ComposeService): Record<string, string> {
  return Object.fromEntries(
    Object.entries(service.environment ?? {}).flatMap(([key, value]) => (value === null ? [] : [[key, String(value)]])),
  );
}

function planOne(name: string, service: ComposeService, extra: ServiceUse, project: ComposeProject): Plan {
  if (!SERVICE_NAME.test(name)) {
    throw refuse(
      name,
      'name',
      'is not a service name: 1 to 31 characters, lowercase letters, digits and "-", starting with a letter',
    );
  }
  refusePowers(name, service);
  refuseUnsupported(name, service);
  const source = sourceOf(name, service, extra);
  const volumes = volumesOf(name, service, extra);
  const healthcheck = healthcheckOf(service);
  const served = serverPathsOf(extra);
  return {
    name,
    source,
    environment: environmentOf(service),
    ...(service.command ? { command: service.command } : {}),
    ...(service.entrypoint ? { entrypoint: service.entrypoint } : {}),
    ...(service.user === undefined ? {} : { user: service.user }),
    ...(service.working_dir === undefined ? {} : { workingDir: service.working_dir }),
    ...runtimeOptionsOf(name, service, extra),
    dependsOn: dependsOn(name, service),
    ...(healthcheck ? { healthcheck } : {}),
    ready: readinessOf(service, healthcheck),
    repoMounts: [
      ...volumes.repoMounts,
      ...fileMounts(name, 'secrets', service, project.secrets, served),
      ...fileMounts(name, 'configs', service, project.configs, served),
    ],
    namedVolumes: volumes.namedVolumes,
    ...(extra.code === undefined ? {} : { code: normalPath(extra.code) }),
    ...(extra.clock === undefined ? {} : { clock: extra.clock }),
  };
}

/**
 * One plan per service of the read, in its order, for the services of `use` and the ones they depend on (planned
 * with no extras). It takes what a service needs to run and its plain docker flags, and leaves out published host
 * ports, networks, restart, container_name, profiles, labels, logging, deploy, pull_policy and `x-` keys. Mounts
 * at the clock directory or the code path are left out, since the server mounts them. Powers a service may not have,
 * mounts from outside the repository and any other key with a value are refused as a ServicesFailed that names the
 * service and the key.
 */
export function planServices(project: ComposeProject, use: Record<string, ServiceUse>): ServicePlan[] {
  const missing = Object.keys(use).find((name) => project.services[name] === undefined);
  if (missing !== undefined) {
    throw new ServicesFailed(`service ${missing}: "use" names a service that the compose file does not have`);
  }
  return Object.entries(project.services).map(([name, service]) => planOne(name, service, use[name] ?? {}, project));
}
