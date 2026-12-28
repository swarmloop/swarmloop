import { posix } from 'path';
import { shellQuote } from '../../core/input/shell-quote';
import { coreListText } from '../limits/core-slices';
import { steadyServeEnv } from '../render/steady-page';
import { serviceVolumeMount } from './args';
import { PROJECT_PIDS, runLabels } from './launch';
import {
  CLOCK_PATH,
  FAKETIME_LIBRARY,
  clockVolume,
  codeVolume,
  namedVolume,
  repoVolume,
  serviceContainer,
  servicesLabel,
} from './service-names';
import type { CpuSlice } from './types';

/** A build context: a path of the repository at the commit under test, or a git address with a full commit. */
export type BuildSource = { path: string } | { address: string };

/** A build as the plan takes it from compose: the main context and Dockerfile, and the build's named contexts. */
export interface ServiceBuild {
  context: BuildSource;
  dockerfile: string;
  args?: Record<string, string>;
  target?: string;
  /** Named contexts: a BuildSource, or the name of a docker image (`docker-image://`) without its scheme. */
  contexts?: Record<string, BuildSource | { image: string }>;
  /** The checkout whose files the build gets from `commit`, as a named context of the same name. */
  repository?: string;
  commit?: string;
}

/** What the launch of a service takes from the compose file and from its entry in `.swarmloop.json`. */
export interface ServicePlan {
  name: string;
  /** An image to pull, or a build of the repository under test at its commit. */
  source: { image: string } | { build: ServiceBuild };
  environment: Record<string, string>;
  command?: string[];
  entrypoint?: string[];
  user?: string;
  workingDir?: string;
  /** The services that start before this one, with what each must reach. */
  dependsOn: { service: string; condition: 'service_started' | 'service_healthy' | 'service_completed_successfully' }[];
  /** compose's healthcheck: off, or a test with its timing as compose's own duration text. */
  healthcheck?:
    | { disabled: true }
    | {
        test: string[];
        interval?: string;
        timeout?: string;
        retries?: number;
        startPeriod?: string;
        startInterval?: string;
      };
  /** When the service counts as ready: its healthcheck passes, its port answers, or it runs and has not exited. */
  ready: { kind: 'healthy' } | { kind: 'port'; port: number } | { kind: 'running' };
  /** Bind mounts of a repository path at a target in the service; each one is a volume of the services network. */
  repoMounts: { path: string; target: string; readonly: boolean }[];
  /** Named volumes of the compose file, each at a target in the service. */
  namedVolumes: { name: string; target: string; readonly: boolean }[];
  /** The path at which the service sees its throwaway copy. */
  code?: string;
  /** The service takes the clock file. */
  clock?: boolean;
  /** tmpfs mounts, each `path[:options]`, one `--tmpfs` each. */
  tmpfs?: string[];
  shmSize?: string;
  /** Run an init process as PID 1; set only when compose says so. */
  init?: true;
  ulimits?: { name: string; soft: number; hard: number }[];
  platform?: string;
  hostname?: string;
}

/** What the launch of a service takes from the step or check it serves. */
export interface ServiceRunContext {
  /** The internal network of the step or check, and the only network the service joins. */
  network: string;
  image: string;
  runKey: string;
  step: string;
  attemptId: string;
  /** The volume that holds libfaketime. */
  faketimeVolume: string;
  /** The cores, weight and memory of the check or step the service serves. A service takes none of its own. */
  served: { cpuSlice: CpuSlice | null; cpuShares: number; memoryCapBytes?: number };
}

const CLOCK_ENV = [
  { name: 'FAKETIME_TIMESTAMP_FILE', value: CLOCK_PATH },
  { name: 'FAKETIME_NO_CACHE', value: '1' },
  { name: 'FAKETIME_DONT_FAKE_MONOTONIC', value: '1' },
  { name: 'LD_PRELOAD', value: FAKETIME_LIBRARY },
];

function serviceEnvArgs(service: ServicePlan): string[] {
  const env = [
    ...steadyServeEnv,
    ...Object.entries(service.environment).map(([name, value]) => ({ name, value })),
    ...(service.clock ? CLOCK_ENV : []),
  ];
  return env.flatMap((item) => ['--env', `${item.name}=${item.value}`]);
}

/** The flags of the compose keys that are plain docker flags: each is given only when the plan sets it. */
function optionArgs(service: ServicePlan): string[] {
  return [
    ...(service.tmpfs ?? []).flatMap((mount) => ['--tmpfs', mount]),
    ...(service.shmSize === undefined ? [] : ['--shm-size', service.shmSize]),
    ...(service.init ? ['--init'] : []),
    ...(service.ulimits ?? []).flatMap(({ name, soft, hard }) => ['--ulimit', `${name}=${soft}:${hard}`]),
    ...(service.platform === undefined ? [] : ['--platform', service.platform]),
    ...(service.hostname === undefined ? [] : ['--hostname', service.hostname]),
  ];
}

/** The health flags of compose's healthcheck. A CMD test is quoted into the shell string `--health-cmd` takes. */
function healthArgs(check: ServicePlan['healthcheck']): string[] {
  if (check === undefined) {
    return [];
  }
  if ('disabled' in check) {
    return ['--no-healthcheck'];
  }
  const [form, ...rest] = check.test;
  const command = form === 'CMD-SHELL' ? rest.join(' ') : rest.map(shellQuote).join(' ');
  const timing: [string, string | number | undefined][] = [
    ['--health-interval', check.interval],
    ['--health-timeout', check.timeout],
    ['--health-retries', check.retries],
    ['--health-start-period', check.startPeriod],
    ['--health-start-interval', check.startInterval],
  ];
  return [
    '--health-cmd',
    command,
    ...timing.flatMap(([flag, value]) => (value === undefined ? [] : [flag, String(value)])),
  ];
}

function serviceMountArgs(service: ServicePlan, ctx: ServiceRunContext): string[] {
  const mounts = [
    ...service.repoMounts.map((mount, index) =>
      serviceVolumeMount(repoVolume(ctx.network, service.name, index), mount.target, mount.readonly),
    ),
    ...service.namedVolumes.map((mount) =>
      serviceVolumeMount(namedVolume(ctx.network, mount.name), mount.target, mount.readonly),
    ),
  ];
  if (service.code !== undefined) {
    mounts.push(serviceVolumeMount(codeVolume(ctx.network, service.name), service.code, false));
  }
  if (service.clock) {
    mounts.push(
      serviceVolumeMount(clockVolume(ctx.network), posix.dirname(CLOCK_PATH), true),
      serviceVolumeMount(ctx.faketimeVolume, posix.dirname(FAKETIME_LIBRARY), true),
    );
  }
  return mounts.flatMap((mount) => ['--mount', mount]);
}

/**
 * The arguments of a project's service after the docker verb. It keeps its image's own user (root included), its own
 * entrypoint and a writable root filesystem, because an ordinary database or web server image does not start
 * otherwise; only what compose sets (user, working directory, entrypoint, healthcheck) replaces them. Its limits
 * are what it is not given: no capability, no privileged mode, no host path, no Docker socket, no proxy or credential
 * env and no network but its own, under a process cap and the cores, weight and memory of what it serves.
 * The run and the create form are this one list, so a refusal of the one holds for the other.
 */
function serviceArgs(verb: ['run', '-d'] | ['create'], service: ServicePlan, ctx: ServiceRunContext): string[] {
  const { cpuSlice, cpuShares, memoryCapBytes } = ctx.served;
  return [
    ...verb,
    '--name',
    serviceContainer(ctx.network, service.name),
    '--network-alias',
    service.name,
    ...runLabels(ctx),
    '--label',
    servicesLabel(ctx.network),
    '--network',
    ctx.network,
    '--pids-limit',
    PROJECT_PIDS,
    ...(memoryCapBytes === undefined ? [] : ['--memory', `${memoryCapBytes}b`]),
    '--cpu-shares',
    String(cpuShares),
    ...(cpuSlice === null ? [] : ['--cpuset-cpus', coreListText(cpuSlice)]),
    ...(service.user === undefined ? [] : ['--user', service.user]),
    ...(service.workingDir === undefined ? [] : ['--workdir', service.workingDir]),
    ...(service.entrypoint === undefined ? [] : ['--entrypoint', service.entrypoint[0] ?? '']),
    ...optionArgs(service),
    ...healthArgs(service.healthcheck),
    ...serviceEnvArgs(service),
    ...serviceMountArgs(service, ctx),
    ctx.image,
    ...(service.entrypoint?.slice(1) ?? []),
    ...(service.command ?? []),
  ];
}

/** The `docker run -d` arguments of a project's service. */
export function serviceRunArgs(service: ServicePlan, ctx: ServiceRunContext): string[] {
  return serviceArgs(['run', '-d'], service, ctx);
}

/** The `docker create` arguments of a project's service: the run form, started later with `docker start`. */
export function serviceCreateArgs(service: ServicePlan, ctx: ServiceRunContext): string[] {
  return serviceArgs(['create'], service, ctx);
}
