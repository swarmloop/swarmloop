import { posix } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { shellQuote } from '../../core/input/shell-quote';
import { isCachePath } from './cache-path';
import type { AgentNetwork, ArchitectureSection, EnvironmentConfig, ProjectHosts } from './manifest-types';
import { NETWORKS, hostsSchema, projectHosts } from '../project/hosts';
import { architectureSchema } from '../project/sections/architecture-schema';

type Fail = (message: string) => never;

/** Refuses the devcontainer.json features swarmloop does not run. */
function refuseUnsupported(raw: Record<string, unknown>, fail: Fail): void {
  if (raw.features && typeof raw.features === 'object' && Object.keys(raw.features).length > 0) {
    fail('"features" are not supported yet; install those tools in the Dockerfile or use an image that has them');
  }
  if (raw.dockerComposeFile !== undefined) {
    fail('"dockerComposeFile" is not supported; use "image" or "build"');
  }
}

/** Where the toolchain comes from: a Dockerfile with its build context, or an image. */
function sourceOf(
  raw: Record<string, unknown>,
  file: string,
  fail: Fail,
): Pick<EnvironmentConfig, 'image' | 'dockerfile' | 'context'> {
  const base = posix.dirname(file);
  const build = (raw.build ?? {}) as Record<string, unknown>;
  const dockerfile = typeof build.dockerfile === 'string' ? build.dockerfile : raw.dockerFile;
  if (typeof dockerfile === 'string' && dockerfile !== '') {
    const relative = typeof build.context === 'string' ? build.context : ((raw.context as string | undefined) ?? '.');
    return {
      dockerfile: inside(posix.join(base, dockerfile), fail),
      context: inside(posix.join(base, relative), fail),
    };
  }
  if (typeof raw.image === 'string' && raw.image !== '') {
    return { image: imageName(raw.image, fail) };
  }
  return fail('give "image" or "build.dockerfile"');
}

/** The `hosts` of the swarmloop customizations, checked against the schema. */
function customHosts(
  own: Record<string, unknown>,
  network: AgentNetwork | undefined,
  fail: Fail,
): ProjectHosts | undefined {
  const checkedHosts = own.hosts === undefined ? undefined : hostsSchema.validate(own.hosts);
  if (checkedHosts?.error) {
    fail(`hosts: ${checkedHosts.error.details.map((detail) => detail.message).join('; ')}`);
  }
  return projectHosts(checkedHosts?.value as ProjectHosts | undefined, network, fail);
}

/** The `architecture` section of the swarmloop customizations, checked against the schema. */
function customArchitecture(own: Record<string, unknown>, fail: Fail): ArchitectureSection | undefined {
  if (own.architecture === undefined) {
    return undefined;
  }
  const checked = architectureSchema.validate(own.architecture);
  if (checked.error) {
    fail(`architecture: ${checked.error.details.map((detail) => detail.message).join('; ')}`);
  }
  return checked.value as ArchitectureSection;
}

/** The part of devcontainer.json swarmloop understands: image or build, the create commands, and its own customizations. */
export function fromDevcontainer(text: string, file: string): EnvironmentConfig {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(stripJsonComments(text)) as Record<string, unknown>;
  } catch {
    throw new SwarmloopError(`${file}: is not valid JSON`);
  }
  const fail: Fail = (message) => {
    throw new SwarmloopError(`${file}: ${message}`);
  };
  refuseUnsupported(raw, fail);
  const { image, dockerfile, context } = sourceOf(raw, file, fail);
  const own = ((raw.customizations as Record<string, unknown> | undefined)?.swarmloop ?? {}) as Record<string, unknown>;
  const network = NETWORKS.find((item) => item === own.network);
  const hosts = customHosts(own, network, fail);
  const architecture = customArchitecture(own, fail);
  const setup = [raw.onCreateCommand, raw.updateContentCommand, raw.postCreateCommand]
    .map(lifecycleCommand)
    .filter((command) => command !== '')
    .join(' && ');
  return {
    source: file,
    ...(image ? { image } : {}),
    ...(dockerfile ? { dockerfile, context } : {}),
    ...(setup ? { setup } : {}),
    cache: strings(own.cache).filter(isCachePath),
    checks: strings(own.checks),
    ...(NETWORKS.includes(own.network as AgentNetwork) ? { network: own.network as AgentNetwork } : {}),
    ...(hosts ? { hosts } : {}),
    ...(architecture ? { architecture } : {}),
  };
}

/** A name that starts with "-" would be read by docker as an option. */
function imageName(name: string, fail: (message: string) => never): string {
  return name.startsWith('-') ? fail('"image" must not start with "-"') : name;
}

function inside(path: string, fail: (message: string) => never): string {
  const normal = posix.normalize(path);
  if (normal === '..' || normal.startsWith('../') || posix.isAbsolute(normal)) {
    return fail(`${path} is outside the repository`);
  }
  if (normal.startsWith('-')) {
    return fail(`${path} must not start with "-"`);
  }
  return normal;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : [];
}

/** A lifecycle command is a shell string, an argv array, or an object of named commands that may run in parallel. */
export function lifecycleCommand(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value.map((item) => shellQuote(String(item))).join(' ');
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .map(lifecycleCommand)
      .filter((command) => command !== '')
      .map((command) => `(${command})`)
      .join(' && ');
  }
  return '';
}

/** devcontainer.json is JSON with comments and trailing commas. */
export function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? '';
    const next = text[at + 1] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += next;
        at += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && next === '/') {
      while (at < text.length && text[at] !== '\n') {
        at += 1;
      }
      out += '\n';
    } else if (char === '/' && next === '*') {
      at = text.indexOf('*/', at + 2);
      at = at === -1 ? text.length : at + 1;
    } else {
      out += char;
    }
  }
  return withoutTrailingCommas(out);
}

function withoutTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += text[at + 1] ?? '';
        at += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === ',' && /^\s*[}\]]/.test(text.slice(at + 1))) {
      continue;
    }
    out += char;
  }
  return out;
}
