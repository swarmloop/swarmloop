import { In } from 'typeorm';
import { settled } from '../../contract/steps/subtask';
import type { BacklogTaskRecord } from '../../history/backlog/backlog.repository';
import type { RunEntity } from '../../history/entities';
import type { ListedRun } from '../../history/runs/reads/listed-runs';
import type { RunRepository } from '../../history/runs/run.repository';

/** A run as one backlog pass reads it: every column but the brief, which nothing in the pass uses. */
export type PassRun = ListedRun;

/**
 * The runs one backlog pass looks at, read once: the runs of the tasks that are not settled in one statement, then
 * their parts one statement for each level of parts, until a level is empty. A settled task keeps its stored status, so
 * its run is not read.
 */
export class PassRuns {
  private constructor(
    private readonly byKey: ReadonlyMap<string, PassRun>,
    private readonly partsOfRun: ReadonlyMap<number, PassRun[]>,
  ) {}

  static async read(runs: RunRepository, records: readonly BacklogTaskRecord[]): Promise<PassRuns> {
    const keys = records.flatMap((record) => (settled(record) || record.runKey === null ? [] : [record.runKey]));
    const top = keys.length > 0 ? await runs.listedRuns({ key: In(keys) }) : [];
    const parts = new Map<number, PassRun[]>();
    for (let level = top; level.length > 0;) {
      const found = await runs.listedRuns({ parentRunId: In(level.map((run) => run.id)) });
      for (const part of [...found].sort((a, b) => a.id - b.id)) {
        const siblings = parts.get(part.parentRunId as number) ?? [];
        siblings.push(part);
        parts.set(part.parentRunId as number, siblings);
      }
      level = found;
    }
    return new PassRuns(new Map(top.map((run) => [run.key, run])), parts);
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
