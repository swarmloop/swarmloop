import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewRange } from '../../../contract/api';
import { Clock } from '../../../core/clock';
import { backgroundWork } from '../../../core/runtime/background-work';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { StatsRepository, type FamilyRows } from '../../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../../history/stats/turns';
import { localDay } from '../../done-lately/local-day';
import { OverviewService } from '../overview.service';
import type { OverviewFigures } from './overview-figures';

/** What a socket is asked: the range and the viewer's time-zone offset. */
export interface OverviewQuery {
  range: OverviewRange;
  tz: number;
}

export const queryKey = ({ range, tz }: OverviewQuery): string => `${range}|${tz}`;

/** The run keys moved while a count for a new socket runs. */
type SeedWindow = Set<string>;

interface Kept {
  query: OverviewQuery;
  figures: OverviewFigures;
  /** A count of this query is running on the tail; its figures are not answered from. */
  counting: boolean;
  /** The run keys that changed while it was counted, applied to the new figures when the count ends. */
  missed: Set<string>;
}

/** What one move reads, once, for every kept query. */
interface Reading {
  keys: string[];
  rows: FamilyRows;
  turns: StatsTurnRow[];
  tasks: StatsTaskRow[];
}

/**
 * The Overview's figures of each watched query, kept between live updates. A live update moves them by the families of
 * the changed runs and the turns that changed (one read of each, whatever the number of queries). A query whose local
 * day passed is counted again on the tail, off the live update; that count ends before the module closes.
 */
@Injectable()
export class KeptOverview implements OnModuleDestroy {
  private readonly logger = new Logger(KeptOverview.name);
  private readonly kept = new Map<string, Kept>();
  private readonly listeners = new Set<() => void>();
  /** The keys of a move that failed: the next move reads them again. */
  private owed = new Set<string>();
  /** The keys moved while a new socket's figures are counted, one set for each count in flight. */
  private readonly windows = new Set<SeedWindow>();
  private readonly work = backgroundWork.owner('KeptOverview');
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly clock: Clock,
    private readonly stats: StatsRepository,
    private readonly overview: OverviewService,
  ) {}

  /** Resolves when the counts started so far have ended, counts they start meanwhile included. */
  idle(): Promise<void> {
    return this.work.settled();
  }

  /** Ends the count in flight. */
  async onModuleDestroy(): Promise<void> {
    await this.work.settled();
  }

  /** Starts recording the keys of every move, for figures that are about to be counted for a new socket. */
  begin(): SeedWindow {
    const window: SeedWindow = new Set();
    this.windows.add(window);
    return window;
  }

  /** Ends a window without seeding, for a count that failed or whose socket left. */
  release(window: SeedWindow): void {
    this.windows.delete(window);
  }

  /**
   * Keeps the figures just counted for the query, moved by the keys that changed since `window` began, and gives the
   * figures the query now keeps. A query already kept stays as it is: it was moved by every change, the count was not.
   */
  async seed(query: OverviewQuery, figures: OverviewFigures, window: SeedWindow): Promise<OverviewFigures> {
    this.release(window);
    const earlier = this.kept.get(queryKey(query));
    if (earlier) {
      return earlier.figures;
    }
    const entry: Kept = { query, figures, counting: true, missed: new Set(window) };
    this.kept.set(queryKey(query), entry);
    try {
      await this.catchUp(entry);
    } catch (error) {
      this.logger.warn(`the Overview figures could not be moved, they are tried again: ${String(error)}`);
    }
    entry.counting = false;
    return entry.figures;
  }

  /** The figures of the query; none when it is not kept or is being counted. */
  figures(query: OverviewQuery): OverviewFigures | undefined {
    const entry = this.kept.get(queryKey(query));
    return entry?.counting ? undefined : entry?.figures;
  }

  /** The query is no longer watched. */
  drop(query: OverviewQuery): void {
    this.kept.delete(queryKey(query));
  }

  /** Calls `listener` after each count of a query; the function it returns stops that. */
  onCounted(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Moves the figures of every kept query by the runs with these keys and, when a backlog changed, by the turns and the
   * milestone tasks that changed. With no key owed or given and no backlog change nothing is read. All reads come
   * first, so a read that fails leaves the figures as they were and the keys for the next move. A query whose day passed
   * is counted on the tail, not here.
   */
  async move(runKeys: string[], backlogChanged = false): Promise<void> {
    const keys = [...new Set([...this.owed, ...runKeys])];
    for (const window of this.windows) {
      runKeys.forEach((key) => window.add(key));
    }
    const ready: Kept[] = [];
    for (const entry of this.kept.values()) {
      if (entry.counting) {
        runKeys.forEach((key) => entry.missed.add(key));
      } else if (entry.figures.day !== localDay(this.clock.now(), entry.query.tz)) {
        this.startCount(entry);
      } else {
        ready.push(entry);
      }
    }
    this.owed = new Set();
    if (ready.length === 0 || (keys.length === 0 && !backlogChanged)) {
      return;
    }
    try {
      const reading = await this.read(keys, ready);
      for (const entry of ready) {
        // A query that started counting while the reads ran takes its changes when the count ends.
        if (!entry.counting && this.kept.get(queryKey(entry.query)) === entry) {
          this.apply(entry, reading);
        }
      }
    } catch (error) {
      keys.forEach((key) => this.owed.add(key));
      this.logger.warn(`the Overview figures could not be moved, they are tried again: ${String(error)}`);
    }
  }

  private async read(keys: string[], entries: Kept[]): Promise<Reading> {
    const rows = await this.stats.families(keys);
    const after = Math.min(...entries.map(({ figures }) => figures.lastTurnId));
    const open = entries.flatMap(({ figures }) => figures.openTurnIds);
    const turns = await this.stats.changedTurns(after, [...new Set(open)]);
    return { keys, rows, turns, tasks: await this.stats.milestoneTasks() };
  }

  private apply(entry: Kept, { keys, rows, turns, tasks }: Reading): void {
    entry.figures.moveFamilies(rows, keys);
    entry.figures.moveTurns(turns);
    entry.figures.setTasks(tasks);
  }

  private startCount(entry: Kept): void {
    entry.counting = true;
    this.tail = this.work.track(
      this.tail
        .catch(() => undefined)
        .then(() => this.count(entry))
        .catch((error: unknown) => {
          entry.counting = false;
          this.logger.warn(
            `the Overview figures could not be counted again, the next move tries again: ${String(error)}`,
          );
        }),
    );
  }

  private async count(entry: Kept): Promise<void> {
    const figures = await this.overview.figuresOf(entry.query.range, entry.query.tz);
    if (this.kept.get(queryKey(entry.query)) !== entry) {
      return;
    }
    entry.figures = figures;
    await this.catchUp(entry);
    entry.counting = false;
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** Moves the entry's figures by its missed keys, and by the keys that come while each read runs, until none are left. */
  private async catchUp(entry: Kept): Promise<void> {
    const current = (): boolean => this.kept.get(queryKey(entry.query)) === entry;
    do {
      const keys = [...entry.missed];
      entry.missed.clear();
      let reading: Reading;
      try {
        reading = await this.read(keys, [entry]);
      } catch (error) {
        keys.forEach((key) => this.owed.add(key));
        throw error;
      }
      if (current()) {
        this.apply(entry, reading);
      }
    } while (entry.missed.size > 0 && current());
  }
}
