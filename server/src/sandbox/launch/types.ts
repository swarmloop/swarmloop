import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { SandboxMount } from '../../core/files/sandbox-mount';

/** The hosts a project manifest added to `allowHosts`, and the hosts of the checkout's remotes. The guard checks them again. */
export interface ManifestHosts {
  hosts: string[];
  origins: string[];
}

export interface SandboxLaunch {
  runtime: RuntimeName;
  runKey: string;
  step: string;
  /** The attempt that starts the container. Empty for a container that no attempt owns. */
  attemptId: string;
  mounts: SandboxMount[];
  /** The folders a `/work` mount may come from: the repositories the server is given and `worktrees/`. */
  workRoots: string[];
  /** The one empty folder a container with no checkout gets at /work; the mount check accepts exactly this host path. */
  emptyWork: string;
  allowHosts: string[];
  /** The part of `allowHosts` that comes from the project manifest. */
  manifestHosts?: ManifestHosts;
  command: string[];
  userId: number;
  /** Only the runtime model key. Other tokens stay out of the container. */
  env?: { name: string; value: string }[];
  /** Names the container gets with an empty value, to clear what the image or a profile would set. */
  unsetEnv?: string[];
  /** Durable home for the vendor session. Replaces the /home/sandbox tmpfs. */
  statePath?: string;
  /** The state folder as the daemon mounts it at /home/sandbox, resolved through the server's own mounts. */
  stateMount?: SandboxMount;
  /** Run in the project's own image, with the agent CLI mounted read-only from a volume. */
  project?: ProjectLaunch;
  /** The run folder mounted at /tmp of a project container. Every project container has one; no other does. */
  tmp?: SandboxMount;
  /** The check network of one capture call (`swarmloop-check-<key>-<n>`). Only a project container with no hosts may join it. */
  network?: string;
  /** The address on the internal sandbox network. Its policy on the egress proxy decides what it reaches. */
  egress?: { ip: string };
  /**
   * The server cannot read this container's result after a restart, because its output reaches the server only
   * through the process that started it.
   */
  resultLost?: boolean;
  /** Attach the caller's stdin. */
  stdin?: boolean;
  /** The memory the container may take. Set by the service from the memory Docker has less the reserve. */
  memoryCapBytes?: number;
  /** The number of the check place the command runs in. Set by the check pool. */
  checkPlace?: number;
  /** The cores at check admission, or set by the service for other launches. Null keeps unknown cores. */
  cpuSlice?: CpuSlice | null;
}

/** The core numbers a container gets, in order. */
export interface CpuSlice {
  cores: number[];
}

export interface ProjectLaunch {
  image: string;
  /** The volume that holds the agent image's /opt/swarmloop. */
  cliVolume: string;
  /** PATH of the project image. The CLI directory goes in front of it. */
  path: string;
  /** The image has no CA bundle of its own, so OpenSSL tools use the one from the CLI volume. */
  certFile: boolean;
  /** Package-manager caches below /home/sandbox, kept between runs. */
  caches: SandboxMount[];
  /** A shell command to run instead of the agent CLI, for the setup of the environment. */
  shell?: string;
  /** The project's services beside this container. */
  services?: {
    /** Set only for an agent step, which also has an egress address; a check keeps its network in SandboxLaunch.network. */
    network?: string;
    /** The services' names and the call door's address, for NO_PROXY. */
    hosts: string[];
    /** SWARMLOOP_SERVICES_URL only. */
    env: { name: string; value: string }[];
    /** The copy and clock volumes, writable, at the fixed /swarmloop/ paths. */
    volumes: { volume: string; containerPath: string }[];
  };
}
