import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import type { FigureReads, QuarterRow } from '../../../history/kept-figures/figure-reads';
import { PLANNER_STEP } from '../../../history/kept-figures/figure-writes';
import { milestoneCost, type MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { localDay } from '../../../core/runtime/local-day';

/**
 * What a milestone's cost is read for: the range's start (null for all time), the last local day, the viewer's offset
 * and the tasks' spend of each milestone in the range. A range the figures read by day also brings its quarter rows, so
 * they are not read again; a range read by hour leaves them out.
 */
export interface CostRange {
  since: string | null;
  to: string;
  tzOffset: number;
  /** The spend of the milestone's runs in the range, by milestone id. */
  spent: ReadonlyMap<number, number>;
  quarters?: readonly QuarterRow[];
}

/**
 * The cost of each milestone over a range, from kept figures only. All time is `kept`, the milestones' kept totals. A range
 * takes the tasks' cost from the spend of the runs of the range and the planner's from the milestone's planner quarter rows of the
 * range; an active milestone's planner turns count whatever their time, as its kept planner total.
 */
export async function costsInRange(
  reads: FigureReads,
  { since, to, tzOffset, spent, quarters: held }: CostRange,
  milestones: readonly { id: number; status: MilestoneStatus }[],
  kept: ReadonlyMap<number, MilestoneCost>,
): Promise<ReadonlyMap<number, MilestoneCost>> {
  if (since === null) return kept;
  const quarters = held ?? (await reads.quarters({ from: localDay(since, tzOffset), to, tzOffset, unit: 'day' }));
  const planned = new Map<number, number>();
  for (const { step, milestoneId, usd } of quarters) {
    if (step === PLANNER_STEP && milestoneId !== null) planned.set(milestoneId, (planned.get(milestoneId) ?? 0) + usd);
  }
  return new Map(
    milestones.map(({ id, status }): [number, MilestoneCost] => [
      id,
      milestoneCost({
        taskUsd: spent.get(id) ?? 0,
        plannerUsd: status === 'active' ? (kept.get(id)?.plannerUsd ?? 0) : (planned.get(id) ?? 0),
      }),
    ]),
  );
}
