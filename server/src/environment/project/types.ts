import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import type { SampleDraft } from '../../history/visits/visit';
import type { WorkPeaks } from '../../history/visits/work-peaks';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import type { EnvironmentConfig, ServicesConfig } from '../image/manifest-types';

export type { ServicesConfig, ServiceUse } from '../image/manifest-types';

/** A project check command that failed: the repository it runs in, the command and the tail of its output. */
export interface FailedCommand {
  repo: string;
  command: string;
  tail: string;
  /** True when the command did not run because its services did not build or start: the return names the services for it. */
  services?: boolean;
}

/** What an environment is prepared for: a step's mounts, and the runtime of the agent whose CLI the project image gets. */
export interface EnvironmentInput {
  run: RunEntity;
  key: string;
  step: string;
  mounts: SandboxMount[];
  runtime: RuntimeName;
  /** Where the samples of the containers started for this input go: the visit of the step that asked. */
  samples?: SampleDraft[];
  /** Where the samples of those containers are noted under the key of their work, for the kept needs of the visit that asked. */
  peaks?: WorkPeaks;
  /** The start the step that asked already holds in the room (its agent and services): a check run again for it joins that start and asks nothing. */
  heldStart?: string;
  /** The number of the visit of the step that asked, as the run page shows it: where a check's kept files are listed. */
  attempt?: number;
  /** The files the run's plan names: a run that changes the environment's files works without an image that does not build. */
  files?: string[];
  /** The run has an approved look of a state: its browser checks run on every visit, so their kept files are in this visit's attempt. */
  stateLooks?: boolean;
  /**
   * Asked once by a checks visit, with the trees it captured, whether the run has such a look; it decides `stateLooks` for the
   * visit when given. A design task has none, and it is judged from those trees, so the visit captures no tree of its own.
   */
  stateLooksAt?: (trees: Record<string, string>) => Promise<boolean>;
}

/** What a run keeps about its environment: the config it started with and how the setup went. */
export interface EnvironmentRecord {
  repo: string;
  ref?: string;
  config: EnvironmentConfig;
  image?: string;
  setup?: { command: string; image: string; exitCode: number; tail: string };
}

export interface PreparedEnvironment {
  launch: ProjectLaunch;
  record: EnvironmentRecord;
  /** The hosts of the checkout's remotes, for the ceiling of the manifest hosts. Absent when the manifest names none. */
  origins?: string[];
  /** The services the checks start beside a command, and the tree or commit their paths and builds are read at. Absent when none are named. */
  services?: { config: ServicesConfig; commit: string };
  /** The config the changed files name, null when they name no environment, and the tree it was read at, for the checks step. Absent when the head was not read. */
  head?: { config: EnvironmentConfig | null; tree: string };
}

/** What the agent works in: the prepared environment, or only its record when the run is to fix an image that does not build. */
export interface AgentEnvironment extends Omit<PreparedEnvironment, 'launch'> {
  launch?: ProjectLaunch;
}

/** What one check command answered. */
interface CheckResult {
  exitCode: number;
  tail: string;
  /** A browser check's kept files, as the text block a return to implement carries. Absent when it kept none. */
  files?: string;
  /** The renderer's words when the browser check failed because the renderer went away: a wait, not a failure. */
  rendererDown?: string;
}

/** What a check command that ended answered: its result, and the memory it was killed at when it ran out. */
export interface CheckOutcome extends CheckResult {
  outOfMemoryBytes?: number;
  /** The service that did not build or start, or the compose file when no service is known: the command did not run for it. */
  servicesFailed?: string;
}

/** One repository of a checks run: its commands as rows, in order, and what each one answered. */
export interface CheckedRepo {
  mount: SandboxMount;
  prepared: PreparedEnvironment;
  /** Before the first command: the files the commands start from. */
  fingerprint: string;
  rows: CheckCommandEntity[];
  results: (CheckOutcome | undefined)[];
}

/** One reason the checks did not pass. `repeated` is the reason text when its commands failed before on the same files, else empty. */
export interface CheckFailure {
  repo: string;
  body: string;
  repeated: string;
  /** The failed commands, each to run again. Absent for the failure that only reports changed project files. */
  failed?: FailedCommand[];
  /** The failure of the services that did not build or start: said once, and first in the return. */
  services?: boolean;
}
