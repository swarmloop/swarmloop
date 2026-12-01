import { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { RunsView } from '../contract/api';
import { filterRuns } from '../contract/views/run-list';
import type { ClientToServerEvents, LiveRunUsage, ServerToClientEvents } from '../contract/views/live';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { Clock } from '../core/clock';
import { SLOW_MS } from '../core/output/phase-times';
import { DoneLatelyChanges } from './done-lately/changes';
import type { DoneLatelyService } from './done-lately/done-lately.service';
import { type LiveFlowRooms, room } from './live-flow-rooms';
import type { LivePush } from './overview/live-push';
import { RunListChanges } from './run-queries/run-list-changes';
import type { RunListRows } from './run-queries/run-list-rows';
import type { RunUsageReader } from './run-usage';

/** Works out and sends what one batch of changed keys changed, to every socket and the rooms that watch it. */
export class LivePublisher {
  private readonly logger = new Logger(LivePublisher.name);
  private readonly changes = new RunListChanges();
  private readonly doneChanges = new DoneLatelyChanges();

  constructor(
    private readonly rows: RunListRows,
    private readonly clock: Clock,
    private readonly usage: RunUsageReader,
    private readonly doneLately: DoneLatelyService,
    private readonly overviewPush: LivePush,
    private readonly flows: LiveFlowRooms,
    private readonly server: () => Server<ClientToServerEvents, ServerToClientEvents>,
  ) {}

  /** The first connect sets what later run changes are compared with. */
  setBaseline(view: RunsView): void {
    if (!this.changes.hasBaseline()) {
      this.changes.reset(view);
    }
  }

  /** The first connect sets what later Done lately changes are compared with. */
  setDoneBaseline(items: DoneLatelyItem[]): void {
    if (!this.doneChanges.hasBaseline()) {
      this.doneChanges.reset(items);
    }
  }

  /**
   * Sends the changed rows to every socket and the flow of each run, and of its parent, to the room that watches it,
   * then one `usage` event per spent key. A spent key builds no flow and moves no finished item, so a batch of spent
   * keys alone reads no rows. Once a connect set the Done lately baseline, a batch with changed keys or a backlog change
   * works the items out once from the rows read and sends them when they changed. Nothing without a socket.
   */
  async publish(keys: string[], spent: string[], doneDue: boolean): Promise<void> {
    if (this.server().sockets.sockets.size === 0) {
      return;
    }
    const started = this.clock.now();
    try {
      const dueDone = this.doneChanges.hasBaseline() && (keys.length > 0 || doneDue);
      const read = keys.length > 0 || dueDone ? await this.rows.read() : undefined;
      const { recomputed, built } =
        read && keys.length > 0 ? await this.publishChanged(keys, read) : { recomputed: 0, built: 0 };
      const sent = new Map<string, LiveRunUsage>();
      for (const key of spent) {
        for (const entry of await this.usage.entries(key)) {
          sent.set(entry.key, entry);
        }
      }
      for (const entry of sent.values()) {
        this.server().emit('usage', entry);
      }
      if (read && dueDone) {
        await this.publishDone(read.view);
        await this.overviewPush.refresh(read.view);
      }
      const took = this.clock.now() - started;
      if (took > SLOW_MS) {
        this.logger.warn(
          `live update of ${[...new Set([...keys, ...spent])].join(', ')} took ${took} ms, recomputed ${recomputed} rows and built ${built} flows`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'live update failed';
      this.logger.error(message);
    }
  }

  /** The `run` event for the changed keys and the flows of the watched rooms; how many rows were recomputed and flows built. */
  private async publishChanged(
    keys: string[],
    { view, recomputed }: { view: RunsView; recomputed: number },
  ): Promise<{ recomputed: number; built: number }> {
    const { rows, removed } = this.changes.since(view, keys);
    if (rows.length > 0 || removed.length > 0) {
      this.server().emit('run', { rows, removed, counts: filterRuns(view.runs, '', 'all').counts });
    }
    this.flows.prune();
    let built = 0;
    for (const key of keys) {
      if (this.watched(key)) {
        built += 1;
        await this.flows.publish(key);
      }
    }
    // A subtask's step, cost and time show on its parent's page as its task section and figures.
    for (const parent of this.parentsToRefresh(keys, view.runs)) {
      if (this.flows.has(parent)) {
        await this.refreshTasks(parent);
      } else {
        built += 1;
        await this.flows.publish(parent);
      }
    }
    return { recomputed, built };
  }

  /** The `done` event to every socket, only when the items differ from the ones last sent. */
  private async publishDone(view: RunsView): Promise<void> {
    const items = this.doneChanges.since(await this.doneLately.fromView(view));
    if (items) {
      this.server().emit('done', items);
    }
  }

  private watched(key: string): boolean {
    return this.server().sockets.adapter.rooms.has(room(key));
  }

  /** The watched parents of the changed keys that did not change themselves, each once. */
  private parentsToRefresh(keys: string[], runs: Array<{ key: string; parentKey?: string }>): Set<string> {
    const parents = new Set<string>();
    for (const key of keys) {
      const parentKey = runs.find((row) => row.key === key)?.parentKey;
      if (parentKey && !keys.includes(parentKey) && this.watched(parentKey)) {
        parents.add(parentKey);
      }
    }
    return parents;
  }

  private async refreshTasks(parent: string): Promise<void> {
    const entry = (await this.usage.entries(parent)).find((item) => item.key === parent);
    if (entry) {
      const { tokens, usd, cpuPeak, memPeak } = entry;
      await this.flows.publishTasks(parent, { tokens, usd, cpuPeak, memPeak });
    }
  }
}
