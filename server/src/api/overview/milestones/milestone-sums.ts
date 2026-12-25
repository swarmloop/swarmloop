import type { QuarterRow, TotalsRow } from '../../../history/kept-figures/figure-reads';
import type { MilestoneRunFigures } from '../../../history/kept-figures/units/unit-reads';
import { milestoneScope } from '../../../history/kept-figures/figure-writes';
import { keptKindsOf } from '../../stats/returns';

/** Money is added in whole micro-dollars, so a total does not depend on the order it is added in. */
export const MICRO = 1_000_000;

/** The returns by the source that sent the work back. */
export interface ReturnKinds {
  review: number;
  checks: number;
  pipeline: number;
}

/** The merged units of one kind: how many, their spend in micro-dollars, and their times above 0 with how many they are. */
export interface UnitTotals {
  count: number;
  usd: number;
  ms: number;
  timed: number;
}

/** What the range adds up to for one milestone; money is in micro-dollars. */
export interface MilestoneSum {
  kinds: ReturnKinds;
  epics: UnitTotals & { subtasks: number };
  subtasks: UnitTotals;
  shape: { epics: number; subtasks: number };
}

const emptyTotals = (): UnitTotals => ({ count: 0, usd: 0, ms: 0, timed: 0 });

export const emptySum = (): MilestoneSum => ({
  kinds: { review: 0, checks: 0, pipeline: 0 },
  epics: { ...emptyTotals(), subtasks: 0 },
  subtasks: emptyTotals(),
  shape: { epics: 0, subtasks: 0 },
});

const NO_KINDS: ReturnKinds = { review: 0, checks: 0, pipeline: 0 };

const kindsOf = (counts: ReadonlyMap<string, number>): ReturnKinds => ({
  review: counts.get('review') ?? 0,
  checks: counts.get('checks') ?? 0,
  pipeline: counts.get('pipeline') ?? 0,
});

/** The returns by kind of each milestone of a range, from the reasons of the range's quarter rows that have a milestone split. */
export function kindsOfQuarters(quarters: Pick<QuarterRow, 'milestoneId' | 'reasons'>[]): Map<number, ReturnKinds> {
  const kinds = new Map<number, ReturnKinds>();
  for (const { milestoneId, reasons } of quarters) {
    if (milestoneId === null) continue;
    const found = kinds.get(milestoneId) ?? { ...NO_KINDS };
    const added = kindsOf(keptKindsOf(reasons));
    kinds.set(milestoneId, {
      review: found.review + added.review,
      checks: found.checks + added.checks,
      pipeline: found.pipeline + added.pipeline,
    });
  }
  return kinds;
}

/** The returns by kind of each of the milestones since the first run, from the kept totals of their scopes. */
export function kindsOfTotals(
  totals: Pick<TotalsRow, 'scope' | 'kinds'>[],
  milestoneIds: readonly number[],
): Map<number, ReturnKinds> {
  const byScope = new Map(totals.map(({ scope, kinds }) => [scope, kinds]));
  return new Map(
    milestoneIds.flatMap((id): [number, ReturnKinds][] => {
      const kinds = byScope.get(milestoneScope(id));
      return kinds ? [[id, kindsOf(new Map(Object.entries(kinds)))]] : [];
    }),
  );
}

/** What `MilestoneSums.from` reads: the milestones' returns by kind and what their runs come to in the range. */
interface SumsReading {
  kinds: ReadonlyMap<number, ReturnKinds>;
  milestones: readonly MilestoneRunFigures[];
}

/** The figures of each milestone of a range, summed from its kept rows: the returns by kind and the runs' own figures. */
export class MilestoneSums {
  private constructor(private readonly sums: ReadonlyMap<number, MilestoneSum>) {}

  /** The returns by kind are given per milestone; the merged epics, subtasks and the shape of the runs are the database's sums. */
  static from({ kinds, milestones }: SumsReading): MilestoneSums {
    const sums = new Map<number, MilestoneSum>();
    for (const [milestoneId, found] of kinds) sums.set(milestoneId, { ...emptySum(), kinds: { ...found } });
    for (const { milestoneId, epics, subtasks, shape } of milestones) {
      const { count, micro: usd, ms, timed, inside } = epics;
      sums.set(milestoneId, {
        ...(sums.get(milestoneId) ?? emptySum()),
        epics: { count, usd, ms, timed, subtasks: inside },
        subtasks: { count: subtasks.count, usd: subtasks.micro, ms: subtasks.ms, timed: subtasks.timed },
        shape,
      });
    }
    return new MilestoneSums(sums);
  }

  /** What the milestone's rows add up to; zeros for a milestone with none. */
  of(milestoneId: number): MilestoneSum {
    return this.sums.get(milestoneId) ?? emptySum();
  }
}
