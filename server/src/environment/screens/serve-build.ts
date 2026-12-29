import { runLogPath } from '../../core/output/run-logs';
import { dockerFailure } from '../../sandbox/containers/check-network';
import type { Clock } from '../../core/clock';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import type { CpuSlice } from '../../sandbox/launch/types';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { ScreensConfig } from '../image/manifest-types';
import { runShell } from '../project/run-shell';
import type { ShellInput } from '../project/shell-launch';

/** What serving the app and the build before it share. */
export interface ServeBuildDeps {
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'kill' | 'remove' | 'assertReady' | 'stats'>;
  /** The run and its mounts. The container is named after the step with `-screens` added. */
  input: ShellInput;
  /** The check image, as the checks launch it. */
  launch: ProjectLaunch;
  /** The worktree of the project. */
  mount: SandboxMount;
  screens: ScreensConfig;
  /** The capture's round, for the name of the log. */
  round: string;
  /** Set by a check that serves its own app beside others of the repository: its index names its folders. */
  index?: number;
  /** True for a run a person stopped, so a build that ends by that stop is not taken for a memory-cap kill. */
  halted: (key: string) => boolean;
  /** Set by a check that serves its own app: the number and cores of its place, which the build and the serve containers run on. A capture holds none. */
  checkPlace?: { place: number; cpuSlice: CpuSlice | null };
  /** The halt signal of the run: a halt ends the build's wait and removes its container. */
  signal?: AbortSignal;
}

/**
 * Runs `screens.build`, when the project names one, to its end as its own phase before the app is served, under the
 * command limits of every check. The app's start wait begins after it, so a slow build never counts against it. A build
 * that fails is a failure with the end of its output. The build runs like every other check container, with no network
 * and no extra environment; the steady clock, seed and zone are the served app's.
 */
export async function buildBeforeServe(
  deps: ServeBuildDeps,
  unit: string,
): Promise<{ ok: true; note?: string } | { ok: false; log: string }> {
  const { root, clock, sandbox, input, screens, signal } = deps;
  if (screens.build === undefined) {
    return { ok: true };
  }
  const step = `${input.step}-screens-build`;
  const file = runLogPath(root, input.key, `${step}-${deps.round}`);
  const done = await runShell(
    { root, clock, sandbox, halted: deps.halted, signal: signal && (() => signal) },
    { ...input, step, env: undefined, network: undefined },
    deps.launch,
    screens.build,
    deps.mount,
    'checks',
    { index: deps.index ?? 0, name: 'screens build', unit, file },
    undefined,
    deps.checkPlace?.place,
    deps.checkPlace?.cpuSlice,
  ).catch(async (error: unknown) => {
    signal?.throwIfAborted();
    throw await dockerFailure(() => sandbox.assertReady(input.runtime), `docker run ${deps.launch.image}`, error);
  });
  if (done.exitCode === 0) {
    return { ok: true, note: `$ ${screens.build}: the build ended with exit 0; its whole output: ${file}` };
  }
  const memory = done.outOfMemoryBytes === undefined ? '' : ' after it ran out of memory';
  return { ok: false, log: `the screens build failed (exit ${done.exitCode})${memory}:\n${done.tail}` };
}
