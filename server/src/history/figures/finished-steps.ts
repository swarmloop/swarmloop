import { In } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { StepStatEntity } from '../stats/step-stat.entity';
import { FINISHED_ROW } from '../stats/finished';

/** One visit of a finished run, as far as the estimate needs it. */
export interface FinishedStep {
  step: string;
  enteredAt: string;
  lastFinishedAt: string;
}

/** The visits of each run, one entry for each step entry, in the order the log recorded them. */
export async function stepsOfRuns(manager: EntityManager, runIds: number[]): Promise<Map<number, FinishedStep[]>> {
  const byRun = new Map<number, FinishedStep[]>();
  if (runIds.length === 0) return byRun;
  const stats = await manager.find(StepStatEntity, {
    select: { runId: true, step: true, stepStartedAt: true, startedAt: true, finishedAt: true },
    where: { runId: In(runIds), ...FINISHED_ROW },
    order: { id: 'ASC' },
  });
  const latest = new Map<string, FinishedStep>();
  for (const stat of stats) {
    const enteredAt = stat.stepStartedAt ?? stat.startedAt;
    const id = `${stat.runId}\n${stat.step}\n${enteredAt}`;
    const seen = latest.get(id);
    if (seen) {
      if (stat.finishedAt > seen.lastFinishedAt) seen.lastFinishedAt = stat.finishedAt;
      continue;
    }
    const entry = { step: stat.step, enteredAt, lastFinishedAt: stat.finishedAt };
    latest.set(id, entry);
    byRun.set(stat.runId, [...(byRun.get(stat.runId) ?? []), entry]);
  }
  return byRun;
}
