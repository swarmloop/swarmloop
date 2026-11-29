/** A check: a command string, or the command with a short name and the git pathspecs it covers. */
export type CheckEntry = string | { run: string; name?: string; paths?: string[] };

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
  /** `registries`: the agent may install packages itself. `setup`: only setup reaches the registries. */
  network?: AgentNetwork;
  /** Hosts the project needs besides the built-in registries: for its setup, and for the agent. */
  hosts?: ProjectHosts;
  /** The repository's own formats for branches, commits and merge requests. */
  git?: GitSection;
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
