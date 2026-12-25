import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { RunDependencyEntity } from './run-dependency.entity';

/** The run ids that each run in a read depends on, or is needed by. */
type DependencyMap = Map<number, number[]>;

/** The dependencies between runs: which run waits for which. */
@Injectable()
export class RunDependencyRepository {
  constructor(@InjectRepository(RunDependencyEntity) private readonly rows: Repository<RunDependencyEntity>) {}

  /** The runs each of `runIds` depends on. A run with none is absent. */
  async dependenciesOf(runIds: readonly number[]): Promise<DependencyMap> {
    if (runIds.length === 0) return new Map();
    const rows = await this.rows.find({ where: { runId: In([...runIds]) }, order: { dependsOnRunId: 'ASC' } });
    return group(
      rows,
      (row) => row.runId,
      (row) => row.dependsOnRunId,
    );
  }

  /** The runs that depend on each of `runIds`. A run nothing waits for is absent. */
  async dependentsOf(runIds: readonly number[]): Promise<DependencyMap> {
    if (runIds.length === 0) return new Map();
    const rows = await this.rows.find({ where: { dependsOnRunId: In([...runIds]) }, order: { runId: 'ASC' } });
    return group(
      rows,
      (row) => row.dependsOnRunId,
      (row) => row.runId,
    );
  }

  /** The runs `runId` depends on and the runs that depend on it, in run id order, read in one statement. */
  async linksOf(runId: number): Promise<{ dependsOn: number[]; neededBy: number[] }> {
    const rows = await this.rows.find({ where: [{ runId }, { dependsOnRunId: runId }] });
    const ascending = (a: number, b: number): number => a - b;
    return {
      dependsOn: rows.filter((row) => row.runId === runId).map((row) => row.dependsOnRunId).sort(ascending),
      neededBy: rows.filter((row) => row.dependsOnRunId === runId).map((row) => row.runId).sort(ascending),
    };
  }

  /** The runs each of `runIds` depends on through an edge the file chain made. A run with none is absent. */
  async chainedOf(runIds: readonly number[]): Promise<DependencyMap> {
    if (runIds.length === 0) return new Map();
    const rows = await this.rows.find({
      where: { runId: In([...runIds]), chained: true },
      order: { dependsOnRunId: 'ASC' },
    });
    return group(
      rows,
      (row) => row.runId,
      (row) => row.dependsOnRunId,
    );
  }

  /**
   * Makes `dependsOnRunIds` the dependencies of `runId`: the rows it had before and are not in the list go. The ids in
   * `chained` are the edges the file chain made; the others are written by a person, a planner or a split.
   */
  async replace(runId: number, dependsOnRunIds: readonly number[], chained: readonly number[] = []): Promise<void> {
    await this.rows.manager.transaction(async (manager) => {
      await manager.delete(RunDependencyEntity, { runId });
      const rows = unique(dependsOnRunIds).map((dependsOnRunId) => ({
        runId,
        dependsOnRunId,
        chained: chained.includes(dependsOnRunId),
      }));
      if (rows.length > 0) await manager.insert(RunDependencyEntity, rows);
    });
  }

  /** The run is gone: the rows where it waits and the rows where others wait for it go. */
  async removeRun(runId: number): Promise<void> {
    await this.rows.manager.transaction(async (manager) => {
      await manager.delete(RunDependencyEntity, { runId });
      await manager.delete(RunDependencyEntity, { dependsOnRunId: runId });
    });
  }
}

function unique(ids: readonly number[]): number[] {
  return [...new Set(ids)];
}

function group(
  rows: readonly RunDependencyEntity[],
  key: (row: RunDependencyEntity) => number,
  value: (row: RunDependencyEntity) => number,
): DependencyMap {
  const grouped: DependencyMap = new Map();
  for (const row of rows) grouped.set(key(row), [...(grouped.get(key(row)) ?? []), value(row)]);
  return grouped;
}
