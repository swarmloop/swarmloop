import type { Clock } from '../../core/clock';
import type { BudgetFinding } from './query-budget';

const HOUR_MS = 60 * 60 * 1000;

interface LastLine {
  at: number;
  /** The breaches with the same key since that line, none of them written. */
  unwritten: number;
}

/** What names a breach: its operation and what it breaks, by the kind of finding and its statement text, never a count or a value. */
function keyOf(operation: string, findings: BudgetFinding[]): string {
  const broken = findings.map((finding) =>
    finding.rule === 'over budget' ? finding.rule : `${finding.rule}: ${finding.text}`,
  );
  return JSON.stringify([operation, broken.sort()]);
}

/** Decides which breaches of the budget are written: each operation with its findings once an hour, counted by the clock it is given. */
export class BudgetWarnings {
  private readonly last = new Map<string, LastLine>();

  constructor(private readonly clock: Clock) {}

  /**
   * Whether a breach is written now: null when the same operation with the same findings was written within the hour,
   * else how many breaches happened since its last line, this one included (0 when there was no line before).
   */
  take(operation: string, findings: BudgetFinding[]): number | null {
    const key = keyOf(operation, findings);
    const now = this.clock.now();
    const line = this.last.get(key);
    if (line === undefined) {
      this.last.set(key, { at: now, unwritten: 0 });
      return 0;
    }
    if (now - line.at < HOUR_MS) {
      line.unwritten += 1;
      return null;
    }
    this.last.set(key, { at: now, unwritten: 0 });
    return line.unwritten + 1;
  }
}
