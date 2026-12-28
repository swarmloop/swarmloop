import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { StatsPage, StatsRangeWord } from '../../contract/views/stats';
import type { LiveStats } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { backgroundWork } from '../../core/runtime/background-work';
import type { BacklogChange, LiveChange } from '../../live/change';
import type { RunSummary } from '../../contract/views/run-summary';
import { HeldRange } from '../overview/held-range';
import { figureKeysOf } from '../overview/shown-changes';
import { HeldPeriods } from './page/held';
import { StatsPageReport } from './page/report';

/** What a Stats watch asks for. */
export interface StatsQuery {
  range: StatsRangeWord;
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
  /** The page last sent to this socket; null before the first one, so the first message is the whole page. */
  last: StatsPage | null;
}

/** What a watcher is told when its page could not be worked out; it asks again by watching again. */
const NOT_WORKED_OUT = 'the report could not be worked out';

/** A run write that sets or clears the end time: the run entered or left done. */
export function endsRun(change: LiveChange): boolean {
  return change.kind === 'run' && change.columns.includes('endedAt');
}

/** A batch that can move the check names of a page: a check returned, or a run ended and its repository may have moved. */
function movesNames(changes: LiveChange[]): boolean {
  return changes.some((change) => change.kind === 'loop' || endsRun(change));
}

function queryKey({ range, tz }: StatsQuery): string {
  return `${range}|${tz}`;
}

/**
 * Each socket's Stats query and the page last sent it. A change that touches what Stats shows works each distinct query
 * out once and sends each socket the parts that differ from what it last got; any other change reads nothing. The periods
 * of the page are held between changes, and a change reads again only the windows its runs fall in (`HeldPeriods`).
 */
@Injectable()
export class StatsPush implements OnModuleDestroy {
  private readonly logger = new Logger(StatsPush.name);
  private readonly work = backgroundWork.owner('StatsPush');
  private readonly watching = new Map<string, Watching>();
  /** The last pass that answers the queries; the owner runs them one at a time, so answers go out in the order they were worked out. */
  private pass: Promise<void> = Promise.resolve();
  /** The pass that works the queries out again and has not started: a change that comes before it starts shares it. */
  private waiting: Promise<void> | null = null;
  /** The periods of the pages, held until a live change moves the windows its runs fall in. */
  private readonly periods = new HeldPeriods();
  /** The check names of the pages, by the commands they name, held until a check returns or a run ends. */
  private readonly names = new HeldRange<Map<string, string>>(movesNames);

  constructor(private readonly report: StatsPageReport) {}

  /** Waits for the passes that are running or waiting. */
  async onModuleDestroy(): Promise<void> {
    await this.work.close();
  }

  /** Records the socket's query, in place of an earlier one, and sends it the whole page. */
  watch(socket: StatsSocket, query: StatsQuery): Promise<void> {
    const watching: Watching = { socket, query, last: null };
    this.watching.set(socket.id, watching);
    return this.enqueue(() => this.answerGroup([watching]));
  }

  /** The socket shows no Stats any more: it is no longer answered. */
  forget(socketId: string): void {
    this.watching.delete(socketId);
    if (this.watching.size === 0) {
      this.periods.clear();
      this.names.clear();
    }
  }

  /**
   * Answers again only for a change Stats shows: a run's status or figure columns, a visit, a loop row, a removed run, or a
   * backlog change that names milestones (a planner turn's cost). `rows` are the run list's rows, which name each changed
   * run's window.
   */
  refresh(changes: LiveChange[], backlogChanges: BacklogChange[], rows: RunSummary[]): Promise<void> {
    this.periods.observe(changes, rows);
    this.names.observe(changes, backlogChanges);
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
    this.pass = this.work
      .queue(work)
      .catch((error) =>
        this.logger.warn(`the stats were not answered: ${error instanceof Error ? error.message : String(error)}`),
      );
    return this.pass;
  }

  /** One page per distinct query, sent to every socket that watches it. */
  private async answerAll(): Promise<void> {
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    for (const group of groups.values()) {
      await this.answerGroup(group);
    }
    this.periods.endPass();
    this.names.endPass();
  }

  /** Works one query out and sends it to the sockets that watch it, or tells them it could not be worked out. */
  private async answerGroup(group: Watching[]): Promise<void> {
    let page: StatsPage;
    try {
      page = await this.report.report(group[0].query, {
        period: this.periods.offer,
        names: (commands, read) => this.names.of(commands.join('\n'), read),
      });
    } catch (error) {
      this.logger.warn(`the stats were not answered: ${error instanceof Error ? error.message : String(error)}`);
      for (const watching of this.stillWatching(group)) {
        watching.socket.emit('stats', { range: watching.query.range, failed: NOT_WORKED_OUT });
      }
      return;
    }
    for (const watching of this.stillWatching(group)) {
      this.send(watching, page);
    }
  }

  /** The watches of a group whose socket has not left or asked again while the answer was worked out. */
  private stillWatching(group: Watching[]): Watching[] {
    return group.filter((watching) => this.watching.get(watching.socket.id) === watching);
  }

  private send(watching: Watching, page: StatsPage): void {
    const part = viewPartOf(watching.last, page);
    if (part) {
      watching.last = page;
      watching.socket.emit('stats', { range: watching.query.range, part });
    }
  }
}
