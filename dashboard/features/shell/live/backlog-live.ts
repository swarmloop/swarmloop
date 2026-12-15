import type { LiveBacklog } from '@contract/backlog/chat';
import type { RunChange } from '@contract/views/run-list';

/** What the backlog handling of the store holds. */
interface BacklogState {
  /** Per backlog, a number that moves when its conversation or one of its runs changes. */
  backlogStamps: Record<string, number>;
  /** Per backlog, when its newest planner or person message was written, from the `backlog` events that carried one. */
  lastMessageAt: Record<string, string>;
}

/** The stamps with one more for each named backlog. */
function bumped(stamps: Record<string, number>, names: Iterable<string>): Record<string, number> {
  const next = { ...stamps };
  for (const name of new Set(names)) next[name] = (next[name] ?? 0) + 1;
  return next;
}

/** The backlog stamps' reaction to `backlog` events and to run changes of labelled runs. */
export class BacklogLive {
  // What a backlog's page shows of its labelled runs, so a resent row that did not change moves nothing.
  private readonly labelled = new Map<string, { shown: string; backlog: string }>();

  private changedBacklogs(change: RunChange): string[] {
    const names: string[] = [];
    for (const key of change.removed) {
      const gone = this.labelled.get(key);
      if (gone) names.push(gone.backlog);
      this.labelled.delete(key);
    }
    for (const run of change.rows) {
      if (!run.backlog) continue;
      const shown = JSON.stringify([run.status, run.state, run.currentStep, run.backlog]);
      if (this.labelled.get(run.key)?.shown !== shown) names.push(run.backlog.name);
      this.labelled.set(run.key, { shown, backlog: run.backlog.name });
    }
    return names;
  }

  /** The patch for a `run` change: the stamp of each backlog whose labelled rows changed what its page shows. */
  onRun(state: BacklogState, change: RunChange): Pick<BacklogState, 'backlogStamps'> {
    return { backlogStamps: bumped(state.backlogStamps, this.changedBacklogs(change)) };
  }

  /** The patch for a `backlog` event: the backlog's stamp, and the time of its newest message when the event has one. */
  onBacklog(state: BacklogState, entry: LiveBacklog): Partial<BacklogState> {
    return {
      backlogStamps: bumped(state.backlogStamps, [entry.backlog]),
      ...(entry.message ? { lastMessageAt: { ...state.lastMessageAt, [entry.backlog]: entry.message.createdAt } } : {}),
    };
  }
}
