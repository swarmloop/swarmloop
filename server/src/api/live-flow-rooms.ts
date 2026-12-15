import { NotFoundException } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import type { FlowView, RunSummary } from '../contract/api';
import type { ClientToServerEvents, LiveFlow, LiveRunUsage, ServerToClientEvents } from '../contract/views/live';
import { flowPartOf } from '../contract/views/live-parts';
import type { LiveChange } from '../live/change';
import type { RunQueriesService } from './run-queries/run-queries.service';
import { layParts } from './run-queries/flow-page';
import { partsTouched, type FlowPartName } from './run-queries/flow-parts';
import { movesStoredLine, TASK_SECTION_KEYS, taskSectionFromRows, type TaskSection } from './run-queries/tasks';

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
   * Sends the room of a run the parts of its page that these changes touch, laid over the last page it got and sent
   * when they differ. A room with no page yet gets the whole page.
   */
  async publish(key: string, changes: LiveChange[]): Promise<void> {
    const last = this.sent.get(key)?.view;
    const parts = partsTouched(changes);
    if (last && parts.size === 0) {
      return;
    }
    const view = last ? await this.partsOver(last, key, parts) : await this.flowOf(key);
    if (view) {
      this.send(key, view);
    }
  }

  /**
   * Lays the task section and the figures of a run over the last page its room got, and sends the parts of it that
   * differ. `subtasks` are the changes of its subtasks in this batch and `rows` the rows re-read for it: each changed
   * subtask's line comes from its row, and the section is built whole only for a change its row cannot give.
   */
  async publishTasks(key: string, figures: Figures, subtasks: LiveChange[], rows: RunSummary[]): Promise<void> {
    const last = this.sent.get(key)?.view;
    if (!last) {
      return;
    }
    const section = await this.sectionOf(last, key, subtasks, rows);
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

  /** The task section from the rows of the changed subtasks, and from the epic's documents only for a change they cannot give. */
  private async sectionOf(
    last: FlowView,
    key: string,
    subtasks: LiveChange[],
    rows: RunSummary[],
  ): Promise<TaskSection | null> {
    const moved = [...new Set(subtasks.filter(movesStoredLine).map((change) => change.key))];
    const stored = moved.length > 0 ? await this.runs.storedLines(moved) : new Map();
    return taskSectionFromRows(last, key, subtasks, rows, stored) ?? (await this.tasksOf(key));
  }

  private async partsOver(last: FlowView, key: string, parts: ReadonlySet<FlowPartName>): Promise<FlowView | null> {
    const built = await unlessMissing(() => this.runs.flowParts(key, parts));
    return built ? layParts(last, built) : null;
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
