export interface SandboxMount {
  hostPath: string;
  containerPath: string;
  /** Path the Docker daemon bind-mounts. Equals hostPath when the server runs on the host. */
  daemonPath?: string;
  /** Named volume shared by the server and the sandbox. Mutually exclusive with daemonPath. */
  volume?: string;
  /** Folder of the volume the container sees, without a leading slash. Unset mounts the whole volume. */
  volumeSubpath?: string;
  readonly?: boolean;
  /** A read-only repository's copy: git-wise untouched, its changes read by no diff, snapshot or check. */
  scratch?: boolean;
}
