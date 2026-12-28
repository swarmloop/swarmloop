import type { RunsView, RunSummary } from '../../../contract/api';

/** Newest first, then by key. */
export function newestFirst(a: RunSummary, b: RunSummary): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.key < b.key ? 1 : -1;
}

/** The run rows last sent to the sockets, by key. */
export class RunListChanges {
  private readonly sent = new Map<string, RunSummary>();
  private based = false;

  hasBaseline(): boolean {
    return this.based;
  }

  /** The rows of the first connect's read are what later changes are compared with. */
  reset(view: RunsView): void {
    this.sent.clear();
    for (const row of view.runs) this.sent.set(row.key, row);
    this.based = true;
  }

  /** Keeps the changed rows and drops the removed keys; nothing before a baseline. */
  apply(rows: RunSummary[], removed: string[]): void {
    if (!this.based) return;
    for (const key of removed) this.sent.delete(key);
    for (const row of rows) this.sent.set(row.key, row);
  }

  /** The kept rows, newest first. */
  view(): RunsView {
    return { runs: [...this.sent.values()].sort(newestFirst) };
  }
}
