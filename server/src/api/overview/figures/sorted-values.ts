import { round } from '../../stats/groups';

/** The first index in `sorted` whose value is not below `value`. */
function lowerBound(sorted: number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * A sorted list of numbers that takes a value in or out without a new sort, and answers the median and the average the
 * statistics' units answer on the plain list.
 */
export class SortedValues {
  private readonly sorted: number[] = [];

  private total = 0;

  get size(): number {
    return this.sorted.length;
  }

  add(value: number): void {
    this.sorted.splice(lowerBound(this.sorted, value), 0, value);
    this.total += value;
  }

  /** Takes one value out; a value that is not kept changes nothing. */
  remove(value: number): void {
    const at = lowerBound(this.sorted, value);
    if (this.sorted[at] !== value) return;
    this.sorted.splice(at, 1);
    this.total -= value;
  }

  /** The median in whole numbers; null when empty. */
  median(): number | null {
    const { length } = this.sorted;
    if (length === 0) return null;
    const middle = length >> 1;
    return Math.round(length % 2 === 1 ? this.sorted[middle] : (this.sorted[middle - 1] + this.sorted[middle]) / 2);
  }

  /** The average in cents; 0 when empty. */
  average(): number {
    return this.sorted.length === 0 ? 0 : round(this.total / this.sorted.length);
  }
}
