import type { BacklogMilestoneView } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { STEPS } from '../../contract/steps/steps';
import type { RunEta } from '../../contract/views/eta';
import { epicEta } from '../../eta/epic-eta';
import type { EtaTable, TaskInput } from '../../eta/eta.types';
import { etaAfter } from '../../eta/run-eta';

/** A task as the milestone cost reads it: its milestone's id and what its run and subtasks cost. */
interface CostedTask {
  milestoneId: number | null;
  usd: number;
}

type MilestoneCost = BacklogMilestoneView['cost'];

/**
 * What a milestone cost: its tasks' spend, subtasks included, and the planner turns stored with it. A turn with no
 * milestone is in none, and no task's spend holds a turn.
 */
export function milestoneCost(
  milestoneId: number,
  tasks: readonly CostedTask[],
  turnUsd: ReadonlyMap<number, number>,
): MilestoneCost {
  const tasksUsd = tasks.filter((task) => task.milestoneId === milestoneId).reduce((sum, task) => sum + task.usd, 0);
  const plannerUsd = turnUsd.get(milestoneId) ?? 0;
  return { usd: tasksUsd + plannerUsd, tasksUsd, plannerUsd };
}

/** A task as the milestone's time left reads it: its slug, status and dependencies, and its run once it has started. */
export interface MilestoneTask {
  slug: string;
  status: SubtaskStatus;
  depends: string[];
  runKey: string | null;
}

/**
 * The time left for the open tasks of a milestone, each task with the stored estimate of its started run by run key;
 * null when none is open. The tasks are an epic whose own work is done: its parent sits at the last step with no time
 * left, so only its tasks count. The estimate has no time when one waits for a person or the longest chain takes longer than usual.
 */
export function milestoneEta(
  tasks: readonly MilestoneTask[],
  etas: ReadonlyMap<string, RunEta>,
  table: EtaTable,
  parallel: number,
  now: string,
): RunEta | null {
  if (!tasks.some((task) => task.status !== 'merged' && task.status !== 'skipped')) return null;
  const inputs: TaskInput[] = tasks.map(({ slug, status, depends, runKey }) => {
    const eta = runKey === null ? undefined : etas.get(runKey);
    return { id: slug, status, depends, ...(eta ? { eta } : {}) };
  });
  return epicEta(STEPS[STEPS.length - 1], etaAfter(0, now), inputs, table, parallel, now) ?? null;
}
