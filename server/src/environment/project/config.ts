import { posix } from 'path';
import Joi from 'joi';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { committedFile } from '../image/committed-file';
import { hostRefusal, remoteHost } from '../../sandbox/launch/hosts';
import type {
  AgentNetwork,
  ArchitectureSection,
  CheckEntry,
  DesignConfig,
  EnvironmentConfig,
  GitSection,
  ProjectHosts,
  ScreensConfig,
} from '../image/manifest-types';
import { CACHE_ROOT, isCachePath } from '../image/cache-path';
import { fromDevcontainer } from '../image/devcontainer-config';
import { BROWSER_CORES, CHECK_CORES } from '../../sandbox/limits/core-slices';
import { NETWORKS, hostsSchema, projectHosts } from './hosts';
import { jsonErrorLine } from './json-error-line';
import { designSchema, repoPath, resolvedDesign, screensSchema } from './sections/screens-schema';
import { architectureSchema } from './sections/architecture-schema';
import { servicesSchema } from './sections/services-schema';
import type { ServicesConfig } from './types';

export const SWARMLOOP_FILE = '.swarmloop.json';
const SWARMLOOP_DIR = '.swarmloop';
export const DEVCONTAINER_FILES = ['.devcontainer/devcontainer.json', '.devcontainer.json'];

/**
 * True when `path`, with a leading `<repo>/` dropped, is a file that defines the repository's environment: its manifest,
 * a file under `.swarmloop/`, a devcontainer file, or the `dockerfile` the environment builds (a devcontainer may name any path).
 */
export function isEnvironmentFile(repo: string, path: string, dockerfile?: string): boolean {
  const own = path.startsWith(`${repo}/`) ? path.slice(repo.length + 1) : path;
  return (
    own === SWARMLOOP_FILE ||
    own.startsWith(`${SWARMLOOP_DIR}/`) ||
    DEVCONTAINER_FILES.includes(own) ||
    own === dockerfile
  );
}

/** The shell command of a check entry. */
export function checkRun(entry: CheckEntry): string {
  return typeof entry === 'string' ? entry : entry.run;
}

/** The cores a check holds: `command` for its command's container and `browser` for its browser on the renderer. */
export function checkCores(entry: CheckEntry | undefined): { command: number; browser: number } {
  const named = typeof entry === 'object' ? entry : undefined;
  return {
    command: named?.cores ?? CHECK_CORES,
    browser: named?.browser === true ? (named.browserCores ?? BROWSER_CORES) : 0,
  };
}

const cachePath = Joi.string().custom((value: string, helpers) =>
  isCachePath(value) ? value : helpers.message({ custom: `"cache" must hold absolute paths under ${CACHE_ROOT}` }),
);

const dockerfilePath = Joi.string().custom((value: string, helpers) =>
  value.startsWith(`${SWARMLOOP_DIR}/`) && posix.normalize(value) === value
    ? value
    : helpers.message({ custom: `"dockerfile" must be a path under ${SWARMLOOP_DIR}/` }),
);

/** Keys of the first format. Unknown keys are allowed, so without this they would be dropped without a word. */
const RENAMED: Record<string, string> = { install: 'setup', verify: 'checks' };

const checkEntry = Joi.alternatives()
  .try(
    Joi.string().min(1),
    Joi.object({
      run: Joi.string().min(1).required(),
      name: Joi.string().min(1),
      paths: Joi.array().items(Joi.string().min(1)).min(1),
      browser: Joi.boolean(),
      artifacts: repoPath('artifacts'),
      cores: Joi.number().strict().integer().min(1),
      browserCores: Joi.number()
        .strict()
        .integer()
        .min(1)
        .when('browser', { is: true, otherwise: Joi.forbidden() })
        .messages({ 'any.unknown': '{{#label}} is only for a check with "browser": true' }),
      services: Joi.array().items(Joi.string().min(1)),
    }),
  )
  .messages({
    'alternatives.match':
      '"checks" entries must be a command string or an object with "run", and optionally "name", "paths", "browser", "artifacts", "cores", "browserCores" and "services"',
    'alternatives.types':
      '"checks" entries must be a command string or an object with "run", and optionally "name", "paths", "browser", "artifacts", "cores", "browserCores" and "services"',
  });

const gitSchema = Joi.object({
  branch: Joi.string().min(1),
  commit: Joi.string().min(1),
  title: Joi.string().min(1),
  target: Joi.string().min(1),
}).unknown(true);

const swarmloopKeys = {
  version: Joi.number().valid(1).required(),
  image: Joi.string()
    .min(1)
    .custom((value: string, helpers) =>
      value.startsWith('-') ? helpers.message({ custom: '"image" must not start with "-"' }) : value,
    ),
  dockerfile: dockerfilePath,
  setup: Joi.string().min(1),
  checks: Joi.array().items(checkEntry),
  docs: Joi.array().items(Joi.string().min(1)).min(1),
  cache: Joi.array().items(cachePath),
  network: Joi.string().valid(...NETWORKS),
  hosts: hostsSchema,
  git: gitSchema,
  screens: screensSchema,
  design: designSchema,
  services: servicesSchema,
  architecture: architectureSchema,
};

const swarmloopSchema = Joi.object(swarmloopKeys).xor('image', 'dockerfile').unknown(true);

/** A manifest that holds only the version and the git section names no environment: it asks for no image. */
const gitOnlySchema = Joi.object(swarmloopKeys).unknown(true);

/** A check's `services` names services of `services.use`: a name the manifest does not define is refused by name. */
function refuseUnknownServices(checks: CheckEntry[], services: ServicesConfig | undefined): void {
  const known = Object.keys(services?.use ?? {});
  const unknown = checks
    .flatMap((entry) => (typeof entry === 'object' ? (entry.services ?? []) : []))
    .find((name) => !known.includes(name));
  if (unknown !== undefined) {
    throw new SwarmloopError(`${SWARMLOOP_FILE}: "services" names ${unknown}, which "services.use" does not define`);
  }
}

function isGitOnly(raw: unknown): boolean {
  const keys = typeof raw === 'object' && raw !== null ? Object.keys(raw) : [];
  return keys.some((key) => key === 'git') && keys.every((key) => key === 'version' || key === 'git');
}
/** Reads a committed revision, so worktree edits cannot redefine the environment. */
export async function readEnvironmentConfig(
  repoPath: string,
  ref = 'HEAD',
  origin: string | null = null,
): Promise<EnvironmentConfig | null> {
  const own = await committedFile(repoPath, SWARMLOOP_FILE, ref);
  if (own !== null) {
    const config = fromSwarmloop(own);
    if (config.image || config.dockerfile) {
      return withCeiling(origin, config);
    }
  }
  for (const file of DEVCONTAINER_FILES) {
    const text = await committedFile(repoPath, file, ref);
    if (text !== null) {
      return withCeiling(origin, fromDevcontainer(text, file));
    }
  }
  return null;
}

/** The hosts of the checkout's remotes, or none. Empty when there is no origin. */
export function originHosts(origin: string | null): string[] {
  return origin ? [remoteHost(origin)] : [];
}

/**
 * The ceiling checks the origin host, and only when the manifest names hosts. A refused host stops the run, one error for the entries of a manifest.
 */
function withCeiling(origin: string | null, config: EnvironmentConfig): EnvironmentConfig {
  if (config.hosts) {
    checkHosts(config, originHosts(origin));
  }
  return config;
}

/** Every host of the manifest must pass the ceiling of `sandbox-launch.ts`. Throws one error naming each refused entry. */
function checkHosts(config: EnvironmentConfig, origins: readonly string[]): void {
  const refused = (['setup', 'agent'] as const).flatMap((kind) =>
    (config.hosts?.[kind] ?? []).flatMap((host) => {
      const reason = hostRefusal(host, kind, origins);
      return reason ? [`${config.source}: hosts.${kind}: ${host} ${reason}`] : [];
    }),
  );
  if (refused.length > 0) {
    throw new SwarmloopError(refused.join('; '));
  }
}

/** A `.swarmloop.json` text that is not JSON: a merge conflict still in the file, or a broken edit. */
export class SwarmloopJsonError extends SwarmloopError {
  constructor(message: string) {
    super(message);
    this.name = 'SwarmloopJsonError';
  }
}

const CONFLICT_MARKER = '<<<<<<< ';

/** The message of a text that does not parse: its line (the marker's, or the first error's) and the parser's words. */
function notJson(text: string, parserWords: string): SwarmloopJsonError {
  const lines = text.split('\n');
  const marker = lines.findIndex((line) => line.startsWith(CONFLICT_MARKER));
  if (marker >= 0) {
    return new SwarmloopJsonError(
      `${SWARMLOOP_FILE}: still holds the markers of a merge conflict at line ${marker + 1}: ${parserWords}`,
    );
  }
  const line = jsonErrorLine(text) ?? 1;
  return new SwarmloopJsonError(`${SWARMLOOP_FILE}: is not valid JSON after an edit, line ${line}: ${parserWords}`);
}

export function fromSwarmloop(text: string): EnvironmentConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw notJson(text, (error as SyntaxError).message);
  }
  const renamed = Object.entries(RENAMED)
    .filter(([old]) => typeof raw === 'object' && raw !== null && old in raw)
    .map(([old, now]) => `"${old}" is now "${now}"`);
  if (renamed.length > 0) {
    throw new SwarmloopError(`${SWARMLOOP_FILE}: ${renamed.join(', ')}`);
  }
  const checked = (isGitOnly(raw) ? gitOnlySchema : swarmloopSchema).validate(raw, { abortEarly: false });
  if (checked.error) {
    throw new SwarmloopError(`${SWARMLOOP_FILE}: ${checked.error.details.map((detail) => detail.message).join('; ')}`);
  }
  const value = checked.value as {
    image?: string;
    dockerfile?: string;
    setup?: string;
    checks?: CheckEntry[];
    docs?: string[];
    cache?: string[];
    network?: AgentNetwork;
    hosts?: ProjectHosts;
    git?: GitSection;
    screens?: ScreensConfig;
    design?: Partial<DesignConfig>;
    services?: ServicesConfig;
    architecture?: ArchitectureSection;
  };
  const hosts = projectHosts(value.hosts, value.network, (message) => {
    throw new SwarmloopError(`${SWARMLOOP_FILE}: ${message}`);
  });
  const checks = value.checks ?? [];
  if (!value.screens && checks.some((entry) => typeof entry !== 'string' && entry.browser)) {
    throw new SwarmloopError(`${SWARMLOOP_FILE}: a browser check needs "screens", which serves the app it tests`);
  }
  refuseUnknownServices(checks, value.services);
  const design = resolvedDesign(value.design, value.screens);
  return {
    source: SWARMLOOP_FILE,
    ...(value.image ? { image: value.image } : {}),
    ...(value.dockerfile ? { dockerfile: value.dockerfile, context: SWARMLOOP_DIR } : {}),
    ...(value.setup ? { setup: value.setup } : {}),
    cache: value.cache ?? [],
    checks,
    ...(value.docs ? { docs: value.docs } : {}),
    ...(value.network ? { network: value.network } : {}),
    ...(hosts ? { hosts } : {}),
    ...(value.git ? { git: value.git } : {}),
    ...(value.screens ? { screens: value.screens } : {}),
    ...(design ? { design } : {}),
    ...(value.services ? { services: value.services } : {}),
    ...(value.architecture ? { architecture: value.architecture } : {}),
  };
}
