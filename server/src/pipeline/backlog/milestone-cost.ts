import type { BacklogMilestoneView } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { STEPS } from '../../contract/steps/steps';
import { epicEta } from '../../eta/epic-eta';
import type { EtaTable, LiveRun, TaskInput } from '../../eta/eta.types';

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

/**
 * A milestone's tasks are an epic whose own work is done: its parent sits at the last step, so only its tasks count.
 * The time left is the epic estimate over the open tasks.
 */
const MILESTONE_PARENT: LiveRun = {
  kind: 'epic',
  state: 'working',
  reason: null,
  currentStep: STEPS[STEPS.length - 1],
  stepStartedAt: null,
  waits: [],
};

/** A task as the milestone's time left reads it: its slug, status and dependencies, and its run once it has started. */
export interface MilestoneTask {
  slug: string;
  status: SubtaskStatus;
  depends: string[];
  runKey: string | null;
}

/**
 * The time left for the open tasks of a milestone in milliseconds, each task with the live run of its started run by
 * run key; null when none is open or one waits for a person.
 */
export function milestoneEta(
  tasks: readonly MilestoneTask[],
  lives: ReadonlyMap<string, LiveRun>,
  table: EtaTable,
  parallel: number,
  now: string,
): number | null {
  if (!tasks.some((task) => task.status !== 'merged' && task.status !== 'skipped')) return null;
  const inputs: TaskInput[] = tasks.map(({ slug, status, depends, runKey }) => {
    const run = runKey === null ? undefined : lives.get(runKey);
    return { id: slug, status, depends, ...(run ? { run } : {}) };
  });
  return epicEta(MILESTONE_PARENT, inputs, table, parallel, now)?.leftMs ?? null;
}
