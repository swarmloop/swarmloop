import type { RunEntity } from '../../../../history/entities';
import type { ListedRun } from '../../../../history/runs/reads/listed-runs';

/** A run as one backlog pass reads it: every column but the prompt, and the head of the prompt. */
export type PassRun = ListedRun;

/**
 * The runs one backlog pass looks at: the runs of the tasks that are not settled, and every run below them. A settled
 * task keeps its stored status, so its run is not read.
 */
export class PassRuns {
  private constructor(
    private readonly byKey: ReadonlyMap<string, PassRun>,
    private readonly partsOfRun: ReadonlyMap<number, PassRun[]>,
  ) {}

  /** The view of the runs of `top` and the runs of `parts` below them, as the pass state read them. */
  static of(top: readonly PassRun[], parts: readonly PassRun[]): PassRuns {
    const below = new Map<number, PassRun[]>();
    for (const part of [...parts].sort((a, b) => a.id - b.id)) {
      below.set(part.parentRunId as number, [...(below.get(part.parentRunId as number) ?? []), part]);
    }
    return new PassRuns(new Map(top.map((run) => [run.key, run])), below);
  }

  /** The run of a task that is not settled, or undefined when the key names none read. */
  runOf(key: string): PassRun | undefined {
    return this.byKey.get(key);
  }

  /** The parts of a run read, in the order they were created. */
  partsOf(run: Pick<RunEntity, 'id'>): PassRun[] {
    return this.partsOfRun.get(run.id) ?? [];
  }
}
