import type { CpuSlice, SandboxLaunch } from '../launch/types';

/** The cores a check takes when it names none: test runners start half or all but one of the cores they see as workers. */
export const CHECK_CORES = 4;

/** The cores a browser check holds for its browser on the renderer when it names none. */
export const BROWSER_CORES = 2;

/** The lowest `count` free cores of `cpus` (all of them when `count` is more), or undefined when fewer are free. */
export function takeCores(cpus: number, taken: ReadonlySet<number>, count: number): number[] | undefined {
  const free = Array.from({ length: cpus }, (_, core) => core).filter((core) => !taken.has(core));
  const wanted = Math.min(count, cpus);
  return free.length >= wanted ? free.slice(0, wanted) : undefined;
}

/** The cores each agent and setup container gets: an equal share for each of the checks that fit at once, and at least one. */
export function agentSliceSize(cpus: number, checksParallel: number): number {
  const places = Math.max(1, Math.min(checksParallel, Math.floor(cpus / CHECK_CORES)));
  return Math.max(1, Math.floor(cpus / places));
}

/** The cores of a slice as a list: a single core `a`, a run `a-b`, and the rest joined with commas. */
export function coreListText(slice: CpuSlice): string {
  const runs: string[] = [];
  const sorted = [...slice.cores].sort((a, b) => a - b);
  for (let start = 0; start < sorted.length;) {
    let end = start;
    while (sorted[end + 1] === (sorted[end] ?? 0) + 1) {
      end += 1;
    }
    runs.push(end === start ? String(sorted[start]) : `${sorted[start]}-${sorted[end]}`);
    start = end + 1;
  }
  return runs.join(',');
}

/** Chooses the slice of each agent and setup container: `size` cores in turns over the cores no browser check holds. A check's cores come only from the check line. */
export class CoreTurns {
  private turn = 0;

  sliceFor(
    machine: { cpus: number } | undefined,
    size: number,
    held: ReadonlySet<number>,
    launch: Pick<SandboxLaunch, 'project' | 'checkPlace'>,
  ): CpuSlice | undefined {
    if (!launch.project || !machine || launch.checkPlace !== undefined) {
      return undefined;
    }
    const all = Array.from({ length: machine.cpus }, (_, core) => core);
    const open = all.filter((core) => !held.has(core));
    const pool = open.length > 0 ? open : all;
    const start = this.turn * size;
    this.turn += 1;
    const cores = Array.from(
      { length: Math.min(size, pool.length) },
      (_, offset) => pool[(start + offset) % pool.length],
    );
    return { cores: cores.filter((core): core is number => core !== undefined) };
  }
}
