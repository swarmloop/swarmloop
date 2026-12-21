import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { StatsView } from '../../contract/api';
import type { LiveStats } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { backgroundWork } from '../../core/runtime/background-work';
import type { BacklogChange, LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { figureKeysOf } from '../overview/shown-changes';
import { StatsReport } from './report';

/** What a Stats watch asks for. */
export interface StatsQuery {
  days: number;
  tz: number;
}

/** The part of a socket the push needs: its id and the `stats` event. */
interface StatsSocket {
  id: string;
  emit(event: 'stats', entry: LiveStats): unknown;
}

interface Watching {
  socket: StatsSocket;
  query: StatsQuery;
  /** The view last sent to this socket; null before the first one, so the first message is the whole view. */
  last: StatsView | null;
}

/** What a watcher is told when its report could not be worked out; it asks again by watching again. */
const NOT_WORKED_OUT = 'the report could not be worked out';

function queryKey({ days, tz }: StatsQuery): string {
  return `${days}|${tz}`;
}

/**
 * Each socket's Stats query and the answer last sent it. A change that touches what Stats shows works each distinct
 * query out once and sends each socket the parts that differ from what it last got; any other change reads nothing.
 * A person's message to a planner is counted by Stats and reaches the hub only as a `backlog` event, so the push
 * listens for it, as LivePush listens for the figures it keeps.
 */
@Injectable()
export class StatsPush implements OnModuleDestroy {
  private readonly logger = new Logger(StatsPush.name);
  private readonly work = backgroundWork.owner('StatsPush');
  private readonly watching = new Map<string, Watching>();
  /** The work that answers the queries: one at a time, so answers go out in the order they were worked out. */
  private pass: Promise<void> = Promise.resolve();
  /** The pass that works the queries out again and has not started: a change that comes before it starts shares it. */
  private waiting: Promise<void> | null = null;

  private readonly stopListening: () => void;

  constructor(
    private readonly report: StatsReport,
    hub: LiveHub,
  ) {
    this.stopListening = hub.onBacklog((entry) => {
      if (entry.message?.author === 'person') {
        void this.answer();
      }
    });
  }

  /** Stops listening and waits for the passes that are running or waiting. */
  async onModuleDestroy(): Promise<void> {
    this.stopListening();
    await this.work.settled();
  }

  /** Resolves when no pass is running or waiting, including a pass queued while an earlier one was awaited. */
  settled(): Promise<void> {
    return this.work.settled();
  }

  /** Records the socket's query, in place of an earlier one, and sends it the whole view. */
  watch(socket: StatsSocket, query: StatsQuery): Promise<void> {
    const watching: Watching = { socket, query, last: null };
    this.watching.set(socket.id, watching);
    return this.enqueue(() => this.answerGroup([watching]));
  }

  /** The socket shows no Stats any more: it is no longer answered. */
  forget(socketId: string): void {
    this.watching.delete(socketId);
  }

  /**
   * Answers again only for a change Stats shows: a run's status or figure columns, a visit, a loop row, a removed run, or a
   * backlog change that names milestones (a planner turn's cost).
   */
  refresh(changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    const touched = figureKeysOf(changes).length > 0 || backlogChanges.some((change) => change.milestones.length > 0);
    return touched ? this.answer() : this.pass;
  }

  /**
   * Works the watched queries out again, after the pass before; nothing while no socket watches. A pass that waits
   * for the one before it already reads the latest state, so a change that comes meanwhile shares it.
   */
  private answer(): Promise<void> {
    if (this.watching.size === 0) {
      return this.pass;
    }
    this.waiting ??= this.enqueue(() => {
      this.waiting = null;
      return this.answerAll();
    });
    return this.waiting;
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.pass = this.work.track(
      this.pass
        .then(work)
        .catch((error) =>
          this.logger.warn(`the stats were not answered: ${error instanceof Error ? error.message : String(error)}`),
        ),
    );
    return this.pass;
  }

  /** One report per distinct query, sent to every socket that watches it. */
  private async answerAll(): Promise<void> {
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    for (const group of groups.values()) {
      await this.answerGroup(group);
    }
  }

  /** Works one query out and sends it to the sockets that watch it, or tells them it could not be worked out. */
  private async answerGroup(group: Watching[]): Promise<void> {
    let view: StatsView;
    try {
      view = await this.report.report(group[0].query);
    } catch (error) {
      this.logger.warn(`the stats were not answered: ${error instanceof Error ? error.message : String(error)}`);
      for (const watching of this.stillWatching(group)) {
        watching.socket.emit('stats', { days: watching.query.days, failed: NOT_WORKED_OUT });
      }
      return;
    }
    for (const watching of this.stillWatching(group)) {
      this.send(watching, view);
    }
  }

  /** The watches of a group whose socket has not left or asked again while the answer was worked out. */
  private stillWatching(group: Watching[]): Watching[] {
    return group.filter((watching) => this.watching.get(watching.socket.id) === watching);
  }

  private send(watching: Watching, view: StatsView): void {
    const part = viewPartOf(watching.last, view);
    if (part) {
      watching.last = view;
      watching.socket.emit('stats', { days: watching.query.days, part });
    }
  }
}
