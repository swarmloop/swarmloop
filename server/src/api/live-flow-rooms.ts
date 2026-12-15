import { NotFoundException } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import type { FlowView, RunSummary } from '../contract/api';
import type { ClientToServerEvents, LiveFlow, LiveRunUsage, ServerToClientEvents } from '../contract/views/live';
import { flowPartOf } from '../contract/views/live-parts';
import type { LiveChange } from '../live/change';
import type { RunQueriesService } from './run-queries/run-queries.service';
import { TASK_SECTION_KEYS, type TaskSection } from './run-queries/tasks';

type LiveServer = Server<ClientToServerEvents, ServerToClientEvents>;
type LiveClient = Socket<ClientToServerEvents, ServerToClientEvents>;

/** The numbers of a run that a `usage` entry carries and the page shows in its metrics. */
type Figures = Pick<LiveRunUsage, 'tokens' | 'usd' | 'cpuPeak' | 'memPeak'>;

export function room(key: string): string {
  return `run:${key}`;
}

/** The run pages last sent to the rooms, so a room gets only the top-level parts of a page that differ from the one it has. */
export class LiveFlowRooms {
  private readonly sent = new Map<string, { view: FlowView }>();

  constructor(
    private readonly runs: RunQueriesService,
    private readonly server: () => LiveServer,
  ) {}

  has(key: string): boolean {
    return this.sent.has(key);
  }

  clear(): void {
    this.sent.clear();
  }

  /** Forgets the pages of rooms that no socket is in any more. */
  prune(): void {
    const rooms = this.server().sockets.adapter.rooms;
    for (const key of this.sent.keys()) {
      if (!rooms.has(room(key))) {
        this.sent.delete(key);
      }
    }
  }

  /** The joiner gets the whole page of a run; the rest of its room gets only the parts that changed since the room's last. */
  async watch(client: LiveClient, key: string): Promise<void> {
    const view = await this.flowOf(key);
    if (!view) {
      return;
    }
    const part = this.record(key, view);
    if (part) {
      client.to(room(key)).emit('flow', part);
    }
    client.emit('flow', { key, view });
  }

  /**
   * Builds the page of a run and sends its room the parts that differ from the last one sent. `_changes` are the
   * changes of the run in this batch; the page is built whole until a part is worked out from them.
   */
  async publish(key: string, _changes: LiveChange[]): Promise<void> {
    const view = await this.flowOf(key);
    if (view) {
      this.send(key, view);
    }
  }

  /**
   * Lays the task section and the figures of a run over the last page its room got, and sends the parts of it that
   * differ. `_subtasks` are the changes of its subtasks in this batch and `_rows` the rows re-read for it; the section
   * is built whole until it is worked out from them.
   */
  async publishTasks(key: string, figures: Figures, _subtasks: LiveChange[], _rows: RunSummary[]): Promise<void> {
    const last = this.sent.get(key)?.view;
    if (!last) {
      return;
    }
    const section = await this.tasksOf(key);
    if (!section) {
      return;
    }
    const view: FlowView = { ...last, metrics: { ...last.metrics, ...figures } };
    const absent: Partial<Record<(typeof TASK_SECTION_KEYS)[number], unknown>> = view;
    for (const name of TASK_SECTION_KEYS) {
      if (!(name in section)) {
        delete absent[name];
      }
    }
    this.send(key, { ...view, ...section });
  }

  send(key: string, view: FlowView): void {
    const part = this.record(key, view);
    if (part) {
      this.server().to(room(key)).emit('flow', part);
    }
  }

  /** Records the page as the room's last; what the room is to be sent, or null when it already has exactly this page. */
  private record(key: string, view: FlowView): LiveFlow | null {
    const part = flowPartOf(this.sent.get(key)?.view, view);
    if (part) {
      this.sent.set(key, { view });
    }
    return part;
  }

  private flowOf(key: string): Promise<FlowView | null> {
    return unlessMissing(() => this.runs.flow(key));
  }

  private tasksOf(key: string): Promise<TaskSection | null> {
    return unlessMissing(() => this.runs.tasks(key));
  }
}

/** A run that is gone gives nothing, so a publish never throws for it. */
async function unlessMissing<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof NotFoundException) {
      return null;
    }
    throw error;
  }
}
