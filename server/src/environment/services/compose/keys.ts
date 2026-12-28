/**
 * The one classification of the keys compose prints for a service and for its build. Taken keys are read by the plan
 * and carried into the launch; powers are judged by refusePowers; left-out keys do not change what a service answers;
 * any other key with a value is refused by name. A key compose adds by itself (a null command, a `networks` default)
 * has no value, so it is never refused.
 */

const TAKEN = [
  'image',
  'build',
  'environment',
  'command',
  'entrypoint',
  'user',
  'working_dir',
  'depends_on',
  'healthcheck',
  'ports',
  'expose',
  'volumes',
  'secrets',
  'configs',
  'tmpfs',
  'shm_size',
  'init',
  'ulimits',
  'platform',
  'hostname',
];

/** Refused by refusePowers, which names the key; accepted here so that the name is not refused twice. */
const POWERS = ['privileged', 'cap_add', 'devices', 'network_mode', 'pid', 'ipc'];

/** Compose has no word of these for a service that answers differently: they are left out of the launch. */
const LEFT_OUT = ['networks', 'restart', 'container_name', 'profiles', 'labels', 'logging', 'deploy', 'pull_policy'];

/** compose merges these into `environment` and `labels` when it resolves the file, so the plan takes them there. */
const MERGED = ['env_file', 'label_file'];

/** The keys of a service the plan accepts. */
export const SERVICE_KEYS: ReadonlySet<string> = new Set([...TAKEN, ...POWERS, ...LEFT_OUT, ...MERGED]);

/** The keys of a build the plan accepts: its context, Dockerfile, arguments, target and additional contexts. Any other build key is refused by name. */
const BUILD_TAKEN = { context: true, dockerfile: true, args: true, target: true, additional_contexts: true };
export const BUILD_KEYS: ReadonlySet<string> = new Set(Object.keys(BUILD_TAKEN));

/** A value compose prints: not null or undefined, not an empty list, not an empty map. `false`, `0` and `""` are values. */
function hasValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === 'object') {
    return Object.keys(value).length > 0;
  }
  return true;
}

/** The first key of an object that the accepted set does not hold, is not an `x-` extension and has a value. */
export function unsupportedKey(value: object, accepted: ReadonlySet<string>): string | undefined {
  return Object.entries(value).find(
    ([key, item]) => !accepted.has(key) && !key.startsWith('x-') && hasValue(item),
  )?.[0];
}
