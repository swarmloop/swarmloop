import { In } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { RunWaitEntity } from './run-wait.entity';

/** The stretches of each run, oldest first. A run with none has an empty list. */
export async function waitsOfRuns(manager: EntityManager, runIds: number[]): Promise<Map<number, RunWaitEntity[]>> {
  const byRun = new Map<number, RunWaitEntity[]>(runIds.map((id) => [id, []]));
  if (runIds.length === 0) return byRun;
  const rows = await manager.find(RunWaitEntity, {
    where: { runId: In(runIds) },
    order: { startedAt: 'ASC', id: 'ASC' },
  });
  for (const row of rows) byRun.get(row.runId)?.push(row);
  return byRun;
}
