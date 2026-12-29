import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { RunEntity } from '../../history/entities';
import type { SampleDraft } from '../../history/visits/visit';
import type { WorkPeaks } from '../../history/visits/work-peaks';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import type { ManifestHosts, ProjectLaunch } from '../../sandbox/launch/launch';
import { setupHosts } from '../../sandbox/launch/hosts';
import type { CpuSlice } from '../../sandbox/launch/types';
import type { WorkNeed } from '../../sandbox/limits/work-room';
import type { SandboxService } from '../../sandbox/sandbox.service';

/** What a shell needs of the run: the same fields as an environment input. */
export interface ShellInput {
  /** Absent for a checkout with no run. */
  run?: RunEntity;
  key: string;
  step: string;
  mounts: SandboxMount[];
  runtime: RuntimeName;
  samples?: SampleDraft[];
  /** Where the samples are noted under the key of their work. */
  peaks?: WorkPeaks;
  /** The check network the container joins instead of having none. */
  network?: string;
  /** The name a check command without an entry of its own (a rerun) is kept under, as its need was read. */
  checkName?: string;
  /** The id of the check place's start in the room, which a check's container joins. */
  start?: string;
  /** Extra environment of the container: only the names the sandbox guard lets through. */
  env?: { name: string; value: string }[];
}

interface ShellLaunchInput {
  input: ShellInput;
  launch: ProjectLaunch;
  command: string;
  mount: SandboxMount;
  phase: 'setup' | 'checks';
  check?: { index: number };
  place?: number;
  cpuSlice?: CpuSlice | null;
  manifest?: ManifestHosts;
  statePath: string;
  /** The run folder the container gets as /tmp. */
  tmp: SandboxMount;
  userId: number;
  /** The check network the container joins instead of having none. Wins over the one of `input`. */
  network?: string;
  /** The kept need of a setup, which waits for it in the gate's line. A check's own line asks the room. */
  need?: WorkNeed;
  /** Told the words of the room while a setup waits for it. */
  onWait?: (text: string) => void;
}

/** The sandbox launch of one setup or check command. */
function shellLaunch(args: ShellLaunchInput): Parameters<SandboxService['spawn']>[0] {
  const { input, launch, command, mount, phase, check, place, manifest, statePath, userId, tmp } = args;
  const network = args.network ?? input.network;
  return {
    runtime: input.runtime,
    runKey: input.key,
    step: check ? `${input.step}-${check.index}` : input.step,
    attemptId: input.run?.activeAttempt ?? '',
    mounts: [mount, ...input.mounts.filter((item) => item !== mount)],
    statePath,
    allowHosts: phase === 'setup' ? setupHosts(manifest?.hosts) : [],
    ...(phase === 'setup' && manifest?.hosts.length ? { manifestHosts: manifest } : {}),
    command: [],
    userId,
    project: { ...launch, shell: command },
    tmp,
    ...(network !== undefined ? { network } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(place !== undefined ? { checkPlace: place } : {}),
    ...(args.cpuSlice !== undefined ? { cpuSlice: args.cpuSlice } : {}),
  };
}

/** Starts the shell with its admission allocation and closes the caller's output on a failed launch. A halt of `signal` ends the start. */
export async function startShell(
  sandbox: Pick<SandboxService, 'spawn'>,
  args: ShellLaunchInput,
  onPaused: () => void,
  onFailure: () => Promise<void>,
  signal?: AbortSignal,
): ReturnType<SandboxService['spawn']> {
  try {
    const hold =
      args.phase === 'setup'
        ? { onPaused, work: 'setup' as const, need: args.need, onWait: args.onWait }
        : { onPaused, work: 'check' as const, start: args.input.start };
    return await sandbox.spawn(shellLaunch(args), hold, signal);
  } catch (error) {
    await onFailure();
    throw error;
  }
}
