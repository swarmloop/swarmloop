import type { RunsView, RunSummary } from '../../contract/api';
import { isListedDone, type RunChange } from '../../contract/views/run-list';
import { RunListCounts } from './run-list-counts';

/** Newest first, then by key. */
function newestFirst(a: RunSummary, b: RunSummary): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.key < b.key ? 1 : -1;
}

/** The run rows last sent to the sockets, by key, and the tab counts moved by each change. */
export class RunListChanges {
  private readonly sent = new Map<string, RunSummary>();
  private counts = new RunListCounts();
  private based = false;

  hasBaseline(): boolean {
    return this.based;
  }

  /** The rows of the first connect's read are what later changes are compared with. */
  reset(view: RunsView): void {
    this.sent.clear();
    for (const row of view.runs) this.sent.set(row.key, row);
    this.counts = new RunListCounts();
    this.counts.move(view.runs, []);
    this.based = true;
  }

  /** Keeps the changed rows and drops the removed keys; nothing before a baseline. */
  apply(rows: RunSummary[], removed: string[]): RunChange | undefined {
    if (!this.based) return undefined;
    for (const key of removed) this.sent.delete(key);
    for (const row of rows) this.sent.set(row.key, row);
    this.counts.move(rows, removed);
    return { rows, removed, counts: this.counts.counts() };
  }

  /**
   * Whether a batch touches a run that is listed done: a changed row or a removed key that was listed done in the kept
   * rows, or a changed row that is listed done now. Asked before `apply`. Nothing before a baseline.
   */
  touchesDone(rows: RunSummary[], removed: string[]): boolean {
    if (!this.based) return false;
    const wasDone = (key: string): boolean => {
      const row = this.sent.get(key);
      return row !== undefined && isListedDone(row.state, row.stateReason);
    };
    return rows.some((row) => isListedDone(row.state, row.stateReason) || wasDone(row.key)) || removed.some(wasDone);
  }

  /** The kept rows, newest first. */
  view(): RunsView {
    return { runs: [...this.sent.values()].sort(newestFirst) };
  }
}
