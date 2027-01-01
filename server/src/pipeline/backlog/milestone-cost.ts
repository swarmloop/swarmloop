import type { BacklogMilestoneView } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { STEPS } from '../../contract/steps/steps';
import type { RunEta } from '../../contract/views/eta';
import { epicEta } from '../../eta/epic-eta';
import type { EtaTable, TaskInput } from '../../eta/eta.types';
import { etaAfter } from '../../eta/run-eta';
import type { FigureReads } from '../../history/kept-figures/figure-reads';
import { milestoneScope } from '../../history/kept-figures/figure-writes';

export type MilestoneCost = BacklogMilestoneView['cost'];

/** The kept totals of a milestone's scope that its cost reads; none for a milestone no call has paid for. */
type CostTotals = Pick<Awaited<ReturnType<FigureReads['totals']>>[number], 'taskUsd' | 'plannerUsd'>;

/** The money to a micro-dollar: kept totals add many floats, and the sum of 0.42 three times is not 1.26. */
const wholeMicros = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

/**
 * What a milestone cost, from its kept totals: its tasks' spend, subtasks included, and the planner turns stored with
 * it. A milestone with no totals cost nothing.
 */
export function milestoneCost(totals: CostTotals | undefined): MilestoneCost {
  const tasksUsd = wholeMicros(totals?.taskUsd ?? 0);
  const plannerUsd = wholeMicros(totals?.plannerUsd ?? 0);
  return { usd: wholeMicros(tasksUsd + plannerUsd), tasksUsd, plannerUsd };
}

/** The kept totals rows of milestone scopes, as `FigureReads.totals` reads them. */
export type MilestoneTotals = Awaited<ReturnType<FigureReads['totals']>>;

/** The cost of each of the milestones by id, from the totals rows of their scopes. */
export function costsOfTotals(totals: MilestoneTotals, milestoneIds: readonly number[]): Map<number, MilestoneCost> {
  const byScope = new Map(totals.map((row) => [row.scope, row]));
  return new Map(milestoneIds.map((id) => [id, milestoneCost(byScope.get(milestoneScope(id)))]));
}

/** The cost of each of the milestones by id, from one read of their kept totals; no read for none. */
export async function milestoneCosts(
  reads: FigureReads,
  milestoneIds: readonly number[],
): Promise<Map<number, MilestoneCost>> {
  if (milestoneIds.length === 0) return new Map();
  return costsOfTotals(await reads.totals(milestoneIds.map(milestoneScope)), milestoneIds);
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
  return epicEta(STEPS[STEPS.length - 1], etaAfter(0, now), inputs, table, parallel, now, 'task') ?? null;
}
