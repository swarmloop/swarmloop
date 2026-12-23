import type { EntityManager } from 'typeorm';
import {
  addToQuarter,
  addToTotals,
  quarterOf,
  type Counts,
  type QuarterFigures,
  type QuarterSplit,
  type TotalFigures,
} from '../../kept-figures/figure-writes';

/** Adds the figures of `add` to `into`: numbers by sum, counts key by key, and the priciest epic by the larger cost. */
function addFigures(into: Record<string, unknown>, add: object): void {
  for (const [name, value] of Object.entries(add)) {
    const kept = into[name];
    if (typeof value === 'number') {
      into[name] = (typeof kept === 'number' ? kept : 0) + value;
    } else if (name === 'priciestEpic') {
      const larger = kept as { usd: number } | undefined;
      if (!larger || (value as { usd: number }).usd > larger.usd) into[name] = value;
    } else {
      const counts = (kept ?? {}) as Counts;
      for (const [key, count] of Object.entries(value as Counts)) counts[key] = (counts[key] ?? 0) + count;
      into[name] = counts;
    }
  }
}

/**
 * The figures of a page of rows, summed by quarter and split and by scope in memory, so that the fill adds each key
 * once, through the same add helpers as the writers.
 */
export class FigureSums {
  private readonly quarters = new Map<string, { at: string; split: QuarterSplit; figures: QuarterFigures }>();
  private readonly totals = new Map<string, TotalFigures>();

  /** A time that is no date has no quarter: the figure stays in the totals only, and the upgrade goes on. */
  addQuarter(at: string, split: QuarterSplit, figures: QuarterFigures): void {
    if (Number.isNaN(Date.parse(at))) return;
    const start = quarterOf(at);
    const key = JSON.stringify([
      start,
      split.backlogId,
      split.milestoneId,
      split.step,
      split.runtime,
      split.model,
      split.effort,
    ]);
    const found = this.quarters.get(key) ?? { at: start, split, figures: {} };
    addFigures(found.figures, figures);
    this.quarters.set(key, found);
  }

  addTotals(scopes: string[], figures: TotalFigures): void {
    for (const scope of scopes) {
      const found = this.totals.get(scope) ?? {};
      addFigures(found, figures);
      this.totals.set(scope, found);
    }
  }

  async flush(manager: EntityManager): Promise<void> {
    for (const { at, split, figures } of this.quarters.values()) await addToQuarter(manager, at, split, figures);
    for (const [scope, figures] of this.totals) await addToTotals(manager, [scope], figures);
    this.quarters.clear();
    this.totals.clear();
  }
}
