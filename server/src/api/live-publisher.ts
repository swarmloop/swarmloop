import { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { RunsView, RunSummary } from '../contract/api';
import type { ClientToServerEvents, ServerToClientEvents } from '../contract/views/live';
import type { Clock } from '../core/clock';
import { inOperation } from '../core/runtime/operation';
import { PhaseTimes, SLOW_MS } from '../core/output/phase-times';
import type { LiveBatch } from '../live/batches';
import type { LiveChange } from '../live/change';
import type { LiveWatches } from '../live/watch-registry';
import type { BacklogLive } from './backlogs/backlog-live';
import { type LiveFlowRooms, room } from './live-flow-rooms';
import type { LivePush } from './overview/live-push';
import type { BacklogFacts } from './overview/scopes/backlog-facts';
import type { StatsPush } from './stats/push';
import { RunListChanges } from './run-queries/run-list/changes';
import type { RunListRows } from './run-queries/run-list/rows';
import type { RunUsageReader } from './run-usage';

/** Works out and sends what one batch of changes changed, to every socket and the rooms that watch it. */
export class LivePublisher {
  private readonly logger = new Logger(LivePublisher.name);
  private readonly changes = new RunListChanges();

  constructor(
    private readonly rows: RunListRows,
    private readonly clock: Clock,
    private readonly usage: RunUsageReader,
    private readonly overviewPush: LivePush,
    private readonly statsPush: StatsPush,
    private readonly flows: LiveFlowRooms,
    private readonly backlogLive: BacklogLive,
    private readonly watches: LiveWatches,
    private readonly facts: BacklogFacts,
    private readonly server: () => Server<ClientToServerEvents, ServerToClientEvents>,
  ) {}

  /** The first connect sets what later run changes are compared with. */
  setBaseline(view: RunsView): void {
    if (!this.changes.hasBaseline()) {
      this.changes.reset(view);
    }
  }

  /**
   * Re-reads the rows the batch names, then hands the batch to the watched reads, so the run lists they answer see the
   * refreshed rows, and sends the flow of each run, and of its parent, to the room that watches it. A spend is a run
   * change of its key for these, so it reaches the lists as a row and the room as `metrics`, and moves no Stats,
   * Overview or backlog figure, since no stored figure moved. Nothing without a socket.
   */
  async publish(batch: LiveBatch): Promise<void> {
    const { changes, spent, backlogChanges } = batch;
    const keys = [...new Set(changes.map((change) => change.key))];
    const moved = [...changes, ...spent.map((key): LiveChange => ({ kind: 'run', key, columns: ['spentUsd'] }))];
    const movedKeys = [...new Set(moved.map((change) => change.key))];
    // With no socket the held backlog facts miss this batch, safely: every Overview and figures watch starts with a whole read.
    if (this.server().sockets.sockets.size === 0) {
      return;
    }
    const phases = new PhaseTimes(this.clock);
    let read: string[] = [];
    try {
      // First, so that a failed read of the run rows below never leaves a batch out of the held facts.
      if (this.factsWatched(batch)) {
        await phases.time('facts', () => this.applyFacts(batch));
      }
      if (movedKeys.length > 0) {
        const update = await this.rows.update(moved, phases);
        read = update.read;
        await this.publishChanged(moved, update, phases);
      }
      await phases.time('watches', () => this.watches.onBatch(moved, backlogChanges));
      if (changes.length > 0 || backlogChanges.length > 0) {
        await phases.time('backlogs', () => this.publishBacklogs(batch));
      }
      const statsDue = changes.length > 0 || backlogChanges.length > 0;
      const overviewDue = this.changes.hasBaseline() && (keys.length > 0 || backlogChanges.length > 0);
      if (statsDue || overviewDue) {
        // One view of the run list for the batch, shared by the Stats and the Overview refresh.
        const view = this.changes.view();
        if (statsDue) {
          await inOperation({ kind: 'live', name: 'live stats' }, () =>
            this.statsPush.refresh(changes, backlogChanges, view.runs),
          );
        }
        if (overviewDue) {
          await phases.time('overview', () => this.overviewPush.refresh(view, changes, backlogChanges));
        }
      }
      if (phases.took() > SLOW_MS) {
        const named = movedKeys.join(', ');
        const ran = read.length > 0 ? `read runs ${read.join(', ')}` : 'read no runs';
        this.logger.warn(`live update of ${named} took ${phases.took()} ms: ${phases.line()}; ${ran}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'live update failed';
      this.logger.error(message);
    }
  }

  /**
   * Whether the batch has stored changes and something answers from the held backlog facts: an Overview watch or the
   * `figures` watch. With none, the held facts miss the batch, safely, since each of them starts with a whole read.
   */
  private factsWatched({ changes, backlogChanges }: LiveBatch): boolean {
    return (
      (changes.length > 0 || backlogChanges.length > 0) &&
      (this.overviewPush.watched() || this.watches.watching('figures'))
    );
  }

  /**
   * Lays the stored changes of the batch over the held backlog facts, once, before the watches and the Overview answer
   * from them; a readiness rebuild since the last read goes with them. A spend moves no stored figure, so it is left out.
   * A failure is logged and the batch goes on: the next answer reads the facts whole.
   */
  private async applyFacts({ changes, backlogChanges }: LiveBatch): Promise<void> {
    try {
      await this.facts.apply([...changes, ...(await this.facts.readinessChanges())], backlogChanges);
    } catch (error) {
      const named = [...changes.map(({ key }) => key), ...backlogChanges.map(({ backlog }) => backlog)];
      this.logger.warn(
        `the held backlog facts were not brought up to date by ${[...new Set(named)].join(', ')}: ${String(error)}`,
      );
    }
  }

  /** One `backlog` event per backlog the batch wrote to or whose task runs it changed, with only the changed items. */
  private async publishBacklogs(batch: LiveBatch): Promise<void> {
    for (const part of await this.backlogLive.parts(batch)) {
      this.server().emit('backlog', part);
    }
  }

  /** The flows of the watched rooms. */
  private async publishChanged(
    changes: LiveChange[],
    update: { rows: RunSummary[]; removed: string[] },
    phases: PhaseTimes,
  ): Promise<void> {
    this.changes.apply(update.rows, update.removed);
    await phases.time('send', () =>
      inOperation({ kind: 'live', name: 'live flow' }, async () => {
        this.flows.prune();
        const keys = [...new Set(changes.map((change) => change.key))];
        for (const key of keys) {
          if (this.watched(key)) {
            await this.flows.publish(key, ofKey(changes, key));
          }
        }
        // A subtask's step, cost and time show on its parent's page as its task section and figures.
        for (const [parent, subtasks] of this.parentsToRefresh(keys, changes, update.rows)) {
          if (this.flows.has(parent)) {
            await this.refreshTasks(parent, subtasks, update.rows);
          } else {
            await this.flows.publish(parent, subtasks);
          }
        }
      }),
    );
  }

  private watched(key: string): boolean {
    return this.server().sockets.adapter.rooms.has(room(key));
  }

  /** The watched parents of the changed keys, each once, with the changes of its subtasks; a parent that changed itself too has its own changes published before. */
  private parentsToRefresh(
    keys: string[],
    changes: LiveChange[],
    runs: Array<{ key: string; parentKey?: string }>,
  ): Map<string, LiveChange[]> {
    const parents = new Map<string, LiveChange[]>();
    for (const key of keys) {
      const parentKey = runs.find((row) => row.key === key)?.parentKey;
      if (parentKey && this.watched(parentKey)) {
        parents.set(parentKey, [...(parents.get(parentKey) ?? []), ...ofKey(changes, key)]);
      }
    }
    return parents;
  }

  private async refreshTasks(parent: string, subtasks: LiveChange[], rows: RunSummary[]): Promise<void> {
    const entry = (await this.usage.entries(parent)).find((item) => item.key === parent);
    if (entry) {
      const { tokens, usd, cpuPeak, memPeak, workedMs } = entry;
      await this.flows.publishTasks(parent, { tokens, usd, cpuPeak, memPeak }, workedMs, subtasks, rows);
    }
  }
}

/** The changes of one run. */
function ofKey(changes: LiveChange[], key: string): LiveChange[] {
  return changes.filter((change) => change.key === key);
}
