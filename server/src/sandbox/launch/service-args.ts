import { posix } from 'path';
import { coreListText } from '../limits/core-slices';
import { steadyServeEnv } from '../render/steady-page';
import { serviceVolumeMount } from './args';
import { PROJECT_PIDS, runLabels } from './launch';
import {
  CLOCK_PATH,
  FAKETIME_LIBRARY,
  clockVolume,
  codeVolume,
  serviceContainer,
  servicesLabel,
} from './service-names';
import type { CpuSlice } from './types';

/** What the launch of a service takes from its entry in `.swarmloop.json`. */
export interface ServiceLaunchSpec {
  name: string;
  env?: Record<string, string>;
  command?: string[];
  /** The path at which the service sees its throwaway copy. */
  code?: string;
  /** The service takes the clock file. */
  clock?: boolean;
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

function serviceEnvArgs(service: ServiceLaunchSpec): string[] {
  const env = [
    ...steadyServeEnv,
    ...Object.entries(service.env ?? {}).map(([name, value]) => ({ name, value })),
    ...(service.clock ? CLOCK_ENV : []),
  ];
  return env.flatMap((item) => ['--env', `${item.name}=${item.value}`]);
}

function serviceMountArgs(service: ServiceLaunchSpec, ctx: ServiceRunContext): string[] {
  const mounts: string[] = [];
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
 * The `docker run` arguments of a project's service. It keeps its image's own user (root included), its own entrypoint
 * and a writable root filesystem, because an ordinary database or web server image does not start otherwise. Its limits
 * are what it is not given: no capability, no privileged mode, no host path, no Docker socket, no proxy or credential
 * env and no network but its own, under a process cap and the cores, weight and memory of what it serves.
 */
export function serviceRunArgs(service: ServiceLaunchSpec, ctx: ServiceRunContext): string[] {
  const { cpuSlice, cpuShares, memoryCapBytes } = ctx.served;
  return [
    'run',
    '-d',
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
    ...serviceEnvArgs(service),
    ...serviceMountArgs(service, ctx),
    ctx.image,
    ...(service.command ?? []),
  ];
}
