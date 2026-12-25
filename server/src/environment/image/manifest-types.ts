import type { ColorScheme } from '../../contract/documents/run-files';

/** The folder, relative to the repository, where a browser check that names none writes its screenshots, videos and traces. @public */
export const DEFAULT_CHECK_ARTIFACTS = 'test-results/';

/**
 * A check: a command string, or the command with a short name and the git pathspecs it covers. A `browser` check
 * gets the renderer's browser and the app `screens` serves. Any check may name an `artifacts` folder, which is kept with the run;
 * a browser check that names none keeps the default one.
 * `cores` is the cores its command uses, and `browserCores` the cores its browser uses on the renderer while it runs.
 */
export type CheckEntry =
  | string
  | {
      run: string;
      name?: string;
      paths?: string[];
      browser?: boolean;
      artifacts?: string;
      cores?: number;
      browserCores?: number;
    };

/** Where the agent's toolchain comes from: the image, one setup command, caches, and the checks it must run. */
export interface EnvironmentConfig {
  source: string;
  image?: string;
  /** Repository-relative Dockerfile and the directory it builds in. */
  dockerfile?: string;
  context?: string;
  setup?: string;
  cache: string[];
  checks: CheckEntry[];
  /** Git pathspecs of files no check command reads unless its own `paths` name them. */
  docs?: string[];
  /** `registries`: the agent may install packages itself. `setup`: only setup reaches the registries. */
  network?: AgentNetwork;
  /** Hosts the project needs besides the built-in registries: for its setup, and for the agent. */
  hosts?: ProjectHosts;
  /** The repository's own formats for branches, commits and merge requests. */
  git?: GitSection;
  /** The pages of the project that a picture can be taken of. Absent: the project names none, and nothing renders. */
  screens?: ScreensConfig;
  /** The design rules and the approval of pictures, with defaults filled. */
  design?: DesignConfig;
}

export interface ScreenSize {
  width: number;
  height: number;
}

export interface ScreenPage {
  name: string;
  path: string;
  sizes: ScreenSize[];
}

export type ScreenSignIn = { page: string; fields: Record<string, string>; submit: string } | { command: string };

export interface ScreensConfig {
  /** The command that builds the app before `serve` starts it; it runs to its end as its own phase under the checks' command limits. */
  build?: string;
  serve: string;
  url: string;
  pages: ScreenPage[];
  signIn?: ScreenSignIn;
  fonts?: string[];
  hosts?: string[];
  /** The colour schemes every page and drawing is drawn in. Absent: `light` only. */
  schemes?: ColorScheme[];
}

export interface DesignConfig {
  rules: string;
  approval: 'person' | 'planner' | 'agent';
  /** How a look is compared. Absent: each reference is judged by its kind, pixels for one the same renderer took, eye for one drawn elsewhere. */
  compare?: 'pixels' | 'eye';
  /** The percent of pixels (0 to 100) a screenshot may differ from a reference the same renderer took. */
  tolerance: number;
  /** Accepted from the file so that it still loads; nothing reads it. */
  mockups?: string;
}

/** The `git` section of the manifest: a template for each name, and the branch merge requests aim at. */
export interface GitSection {
  branch?: string;
  commit?: string;
  title?: string;
  target?: string;
}

export interface ProjectHosts {
  setup?: string[];
  agent?: string[];
}

export type AgentNetwork = 'registries' | 'setup';
