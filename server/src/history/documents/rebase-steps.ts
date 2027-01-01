import type { RelaunchView } from '../../contract/commands/relaunch';
import { stepsOf } from '../../contract/steps/steps';
import type { PhaseName } from '../../contract/steps/steps';
import { normalizePhases } from '../../core/errors/pipeline-result';
import type { EntityManager } from 'typeorm';
import type { FlowEntity, StepStatEntity } from '../entities';

/** The flow rows a relaunch is read from. */
export type RebaseRow = Pick<FlowEntity, 'phases' | 'fromStep' | 'createdAt'>;

/** The phases a flow row names, as the flow runs them; a row nobody can read runs no phase. */
export function phasesOf(row: Pick<FlowEntity, 'phases'>): PhaseName[] {
  try {
    const parsed = JSON.parse(row.phases) as unknown;
    return Array.isArray(parsed)
      ? normalizePhases(parsed.filter((item): item is string => typeof item === 'string'))
      : [];
  } catch {
    return [];
  }
}

/** The steps a rebase row marks to run again, and when it was made. */
export function rebaseStepsOf(row: RebaseRow): { steps: string[]; at: string } {
  return { steps: stepsOf(row.fromStep, phasesOf(row)), at: row.createdAt };
}

/** The one rule for a step that has run on the new head: it has a visit that finished after the relaunch. */
export const finishedAfter = (stat: Pick<StepStatEntity, 'finishedAt'>, at: string): boolean => stat.finishedAt > at;

/** True for a step of the open relaunch that has not run since, given its latest visit. */
export function awaitsRelaunch(
  step: string,
  stat: Pick<StepStatEntity, 'finishedAt'> | undefined,
  relaunch: Pick<RelaunchView, 'steps' | 'at'> | undefined,
): boolean {
  return !!relaunch && relaunch.steps.includes(step) && !(stat && finishedAfter(stat, relaunch.at));
}

/** The run's newest rebase flow row, by the run index, or none when it was never rebased. */
async function latestRebase(manager: EntityManager, runId: number): Promise<RebaseRow | null> {
  const rows: { phases: string; from_step: string | null; created_at: string }[] = await manager.query(
    `SELECT phases, from_step, created_at FROM flows WHERE run_id = $1 AND cause = 'rebase' ORDER BY id DESC LIMIT 1`,
    [runId],
  );
  const [row] = rows;
  return row ? { phases: row.phases, fromStep: row.from_step, createdAt: row.created_at } : null;
}

/** The listed steps the run's latest rebase marked to run again and that have not run since, given each one's newest visit. */
export async function stepsAwaitingRebase(
  manager: EntityManager,
  runId: number,
  visits: ReadonlyMap<string, Pick<StepStatEntity, 'finishedAt'>>,
): Promise<string[]> {
  const row = await latestRebase(manager, runId);
  if (row === null) return [];
  const relaunch = rebaseStepsOf(row);
  return [...visits].filter(([step, stat]) => awaitsRelaunch(step, stat, relaunch)).map(([step]) => step);
}
