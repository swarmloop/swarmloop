import type { RunSummary } from '../../../contract/api';
import { isListedDone, needsYou, type PartCounts } from '../../../contract/views/run-list';
import { isPlanned } from '../../../contract/states/planned';

type Group = 'active' | 'done' | 'planned';

interface Held {
  parentKey: string | undefined;
  group: Group;
  needsYou: boolean;
}

/** The group a top-level row counts under, by the rule of the run list tabs. */
function groupOf(row: RunSummary): Group {
  if (isPlanned(row.state, row.stateReason)) return 'planned';
  return isListedDone(row.state, row.stateReason) ? 'done' : 'active';
}

/**
 * The tab counts of the run list, moved by the rows that changed or left: a row is a group of its own unless its
 * parent is held, and a group counts once under its top-level row's part. Never a pass over every row.
 */
export class RunListCounts {
  private readonly held = new Map<string, Held>();
  private readonly childrenOf = new Map<string, Set<string>>();
  private readonly totals: Record<Group, number> = { active: 0, done: 0, planned: 0 };
  private needing = 0;

  /** Takes the changed rows and drops the removed keys. */
  move(rows: RunSummary[], removed: string[]): void {
    for (const key of removed) this.drop(key);
    for (const row of rows) {
      this.drop(row.key);
      this.hold(row);
    }
  }

  counts(): PartCounts {
    const { active, done, planned } = this.totals;
    return { active, 'needs-you': this.needing, working: active - this.needing, done, planned, all: active + done };
  }

  private hold(row: RunSummary): void {
    // The row is a parent now: its held children stop being top-level rows.
    for (const child of this.childrenOf.get(row.key) ?? []) this.step(child, -1);
    this.held.set(row.key, { parentKey: row.parentKey, group: groupOf(row), needsYou: needsYou(row) });
    if (row.parentKey) this.link(row.parentKey, row.key);
    this.step(row.key, 1);
  }

  private drop(key: string): void {
    const entry = this.held.get(key);
    if (!entry) return;
    this.step(key, -1);
    this.held.delete(key);
    if (entry.parentKey) this.childrenOf.get(entry.parentKey)?.delete(key);
    // Its held children are top-level rows again.
    for (const child of this.childrenOf.get(key) ?? []) this.step(child, 1);
  }

  private link(parentKey: string, key: string): void {
    const siblings = this.childrenOf.get(parentKey) ?? new Set<string>();
    siblings.add(key);
    this.childrenOf.set(parentKey, siblings);
  }

  /** Counts a top-level row's group in or out; a row under a held parent counts nowhere. */
  private step(key: string, by: 1 | -1): void {
    const entry = this.held.get(key);
    if (!entry || (entry.parentKey && this.held.has(entry.parentKey))) return;
    this.totals[entry.group] += by;
    if (entry.needsYou) this.needing += by;
  }
}
