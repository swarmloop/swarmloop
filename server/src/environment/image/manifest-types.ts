import type { ColorScheme } from '../../contract/documents/run-files';

/** The folder, relative to the repository, where a browser check writes its screenshots, videos and traces. @public */
export const DEFAULT_CHECK_ARTIFACTS = 'test-results/';

/**
 * A check: a command string, or the command with a short name and the git pathspecs it covers. A `browser` check
 * gets the renderer's browser and the app `screens` serves, and its `artifacts` folder is kept with the run.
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
  /** The project's own containers (a database, a cache, a legacy) that run beside its checks and its agent. */
  services?: ServiceConfig[];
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

/** One container of the project, from an image or built from a commit of a repository of the backlog. */
export interface ServiceConfig {
  name: string;
  image?: string;
  build?: { repository: string; commit: string; dockerfile: string; context: string };
  env?: Record<string, string>;
  /** Appended after the image, so the image keeps its entrypoint. */
  command?: string[];
  port?: number;
  after?: string[];
  code?: string;
  /** Absent means 'image'. */
  codeFrom?: 'image' | 'commit';
  /** Runs only with codeFrom 'commit'. */
  install?: string;
  /** The service takes the clock file. */
  clock?: boolean;
}

export interface DesignConfig {
  rules: string;
  approval: 'person' | 'planner' | 'agent';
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
