import type { FamilyContribution, ReturnKinds } from '../figures/family-figures';

/** The merged units of one kind: how many, their spend in micro-dollars, and their times above 0 with how many they are. */
export interface UnitTotals {
  count: number;
  usd: number;
  ms: number;
  timed: number;
}

/** What the kept families of one milestone add up to; money is in micro-dollars. */
export interface MilestoneSum {
  /** The spend of the milestone's tasks, subtasks included. */
  usd: number;
  kinds: ReturnKinds;
  epics: UnitTotals & { subtasks: number };
  subtasks: UnitTotals;
  shape: { epics: number; subtasks: number };
}

const emptyTotals = (): UnitTotals => ({ count: 0, usd: 0, ms: 0, timed: 0 });

export const emptySum = (): MilestoneSum => ({
  usd: 0,
  kinds: { review: 0, checks: 0, pipeline: 0 },
  epics: { ...emptyTotals(), subtasks: 0 },
  subtasks: emptyTotals(),
  shape: { epics: 0, subtasks: 0 },
});

function moveUnit(totals: UnitTotals, unit: { usd: number; ms: number }, sign: 1 | -1): void {
  totals.count += sign;
  totals.usd += sign * unit.usd;
  if (unit.ms > 0) {
    totals.ms += sign * unit.ms;
    totals.timed += sign;
  }
}

const isEmpty = (sum: MilestoneSum): boolean =>
  sum.usd === 0 &&
  sum.kinds.review + sum.kinds.checks + sum.kinds.pipeline === 0 &&
  sum.epics.count + sum.subtasks.count + sum.shape.epics + sum.shape.subtasks === 0;

/** The figures of each milestone kept as sums, moved in and out by each family's contribution. */
export class MilestoneSums {
  private readonly sums = new Map<number, MilestoneSum>();

  /** Adds (sign 1) or takes out (sign -1) what the family counts for its milestone; a family with none adds to no milestone. */
  move(family: FamilyContribution, sign: 1 | -1): void {
    const { milestoneId } = family;
    if (milestoneId === null) return;
    const sum = this.sums.get(milestoneId) ?? emptySum();
    sum.usd += sign * family.usd;
    sum.kinds.review += sign * family.kinds.review;
    sum.kinds.checks += sign * family.kinds.checks;
    sum.kinds.pipeline += sign * family.kinds.pipeline;
    for (const epic of family.milestoneUnits.epics) {
      moveUnit(sum.epics, epic, sign);
      sum.epics.subtasks += sign * epic.subtasks;
    }
    for (const subtask of family.milestoneUnits.subtasks) moveUnit(sum.subtasks, subtask, sign);
    sum.shape.epics += sign * family.shape.epics;
    sum.shape.subtasks += sign * family.shape.subtasks;
    if (isEmpty(sum)) this.sums.delete(milestoneId);
    else this.sums.set(milestoneId, sum);
  }

  /** What the milestone's families add up to; zeros for a milestone with none. */
  of(milestoneId: number): MilestoneSum {
    return this.sums.get(milestoneId) ?? emptySum();
  }
}
