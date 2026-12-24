import { NotFoundException } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import type { FlowView, RunSummary } from '../contract/api';
import type { ClientToServerEvents, LiveFlow, ServerToClientEvents } from '../contract/views/live';
import { flowPartOf } from '../contract/views/live-parts';
import type { LiveChange } from '../live/change';
import type { LiveRunUsage } from './run-usage';
import type { RunQueriesService } from './run-queries/run-queries.service';
import type { TaskNotes } from './run-view/visits/documents';
import { layParts } from './run-queries/flow-page';
import { partsTouched, type FlowPartName } from './run-queries/flow-parts';
import { movesStoredLine, TASK_SECTION_KEYS, taskSectionFromRows, type TaskSection } from './run-queries/tasks';

type LiveServer = Server<ClientToServerEvents, ServerToClientEvents>;
type LiveClient = Socket<ClientToServerEvents, ServerToClientEvents>;

/** The numbers of a run that its page shows in its metrics. */
type Figures = Pick<LiveRunUsage, 'tokens' | 'usd' | 'cpuPeak' | 'memPeak'>;

export function room(key: string): string {
  return `run:${key}`;
}

/** The run pages last sent to the rooms, so a room gets only the top-level parts of a page that differ from the one it has. */
export class LiveFlowRooms {
  private readonly sent = new Map<string, { view: FlowView; notes: TaskNotes }>();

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

  /**
   * The joiner gets the whole page of a run; the rest of its room gets only the parts that changed since the room's last.
   * Resolves true when the joiner was sent the page, false for a run that is gone.
   */
  async watch(client: LiveClient, key: string): Promise<boolean> {
    const page = await this.flowOf(key);
    if (!page) {
      return false;
    }
    const part = this.record(key, page.view, page.notes);
    if (part) {
      client.to(room(key)).emit('flow', part);
    }
    client.emit('flow', { key, view: page.view });
    return true;
  }

  /**
   * Sends the room of a run the parts of its page that these changes touch, laid over the last page it got and sent
   * when they differ. A room with no page yet gets the whole page.
   */
  async publish(key: string, changes: LiveChange[]): Promise<void> {
    const last = this.sent.get(key);
    const parts = partsTouched(changes);
    if (last && parts.size === 0) {
      return;
    }
    const page = last ? await this.partsOver(last, key, parts) : await this.flowOf(key);
    if (page) {
      this.send(key, page.view, page.notes);
    }
  }

  /**
   * Lays the task section and the figures of a run over the last page its room got, and sends the parts of it that
   * differ. `workedMs` is the time its subtasks' agents worked. `subtasks` are the changes of its subtasks in this batch
   * and `rows` the rows re-read for it: each changed subtask's line comes from its row, and the section is built whole
   * only for a change its row cannot give.
   */
  async publishTasks(
    key: string,
    figures: Figures,
    workedMs: number,
    subtasks: LiveChange[],
    rows: RunSummary[],
  ): Promise<void> {
    const last = this.sent.get(key);
    if (!last) {
      return;
    }
    const built = await this.sectionOf(last, key, workedMs, subtasks, rows);
    if (!built) {
      return;
    }
    const { section, notes } = built;
    const view: FlowView = { ...last.view, metrics: { ...last.view.metrics, ...figures } };
    const absent: Partial<Record<(typeof TASK_SECTION_KEYS)[number], unknown>> = view;
    for (const name of TASK_SECTION_KEYS) {
      if (!(name in section)) {
        delete absent[name];
      }
    }
    this.send(key, { ...view, ...section }, notes);
  }

  /** `notes` are the plan's task notes the page was built with; a send without them keeps the room's. */
  send(key: string, view: FlowView, notes?: TaskNotes): void {
    const part = this.record(key, view, notes);
    if (part) {
      this.server().to(room(key)).emit('flow', part);
    }
  }

  /** Records the page as the room's last; what the room is to be sent, or null when it already has exactly this page. */
  private record(key: string, view: FlowView, notes?: TaskNotes): LiveFlow | null {
    const last = this.sent.get(key);
    const part = flowPartOf(last?.view, view);
    if (part || (notes && last)) {
      this.sent.set(key, { view, notes: notes ?? last?.notes ?? new Map() });
    }
    return part;
  }

  /** The task section from the rows of the changed subtasks, and from the epic's documents only for a change they cannot give. */
  private async sectionOf(
    last: { view: FlowView; notes: TaskNotes },
    key: string,
    workedMs: number,
    subtasks: LiveChange[],
    rows: RunSummary[],
  ): Promise<{ section: TaskSection; notes: TaskNotes } | null> {
    const moved = [...new Set(subtasks.filter(movesStoredLine).map((change) => change.key))];
    const stored = moved.length > 0 ? await this.runs.storedLines(moved) : new Map();
    const laid = taskSectionFromRows(last.view, last.notes, key, workedMs, subtasks, rows, stored);
    return laid ? { section: laid, notes: last.notes } : await this.tasksOf(key);
  }

  /** The last page with the built parts laid over it; the notes change only when the tasks part was built. */
  private async partsOver(
    last: { view: FlowView; notes: TaskNotes },
    key: string,
    parts: ReadonlySet<FlowPartName>,
  ): Promise<{ view: FlowView; notes: TaskNotes } | null> {
    const built = await unlessMissing(() => this.runs.flowParts(key, parts));
    return built ? { view: layParts(last.view, built), notes: built.notes ?? last.notes } : null;
  }

  private flowOf(key: string): Promise<{ view: FlowView; notes: TaskNotes } | null> {
    return unlessMissing(() => this.runs.flowWithNotes(key));
  }

  private tasksOf(key: string): Promise<{ section: TaskSection; notes: TaskNotes } | null> {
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
