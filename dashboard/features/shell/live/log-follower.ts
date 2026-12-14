import type { LogPage } from '../../../lib/api';
import type { LiveLog } from '@contract/views/live';
import {
  applyLogNote,
  applyLogPart,
  isLogPart,
  LIVE_CHECK_BYTES,
  LIVE_LOG_BYTES,
  shownFromTail,
  type ShownLog,
} from '@contract/views/live-parts';
/** Reads the last `size` bytes of a log, where they start and where the whole log ends; null when the server has none. */
type ReadTail = (key: string, step: string, command: number | undefined, size: number) => Promise<LogPage | null>;

const idOf = (step: string, command: number | undefined): string => `${step}\u0000${command ?? ''}`;

/**
 * The logs of the watched run as the page shows them. A part adds its text to the log it follows; a part that starts past
 * the end of what is held (or has no log yet) makes the follower read the log's tail once, with at most one read per step
 * and command, and apply the messages that arrived meanwhile after it.
 */
export class LogFollower {
  private logs: ShownLog[] = [];
  private readonly reading = new Set<string>();
  private readonly queued = new Map<string, LiveLog[]>();
  private generation = 0;

  constructor(
    private readonly changed: (logs: ShownLog[]) => void,
    private readonly readTail: ReadTail,
  ) {}

  /** Drops every log, and the reads still on their way, when the page watches another run. */
  reset(): void {
    this.generation += 1;
    this.logs = [];
    this.reading.clear();
    this.queued.clear();
  }

  take(entry: LiveLog): void {
    const id = idOf(entry.step, entry.command);
    if (this.reading.has(id)) {
      this.queued.set(id, [...(this.queued.get(id) ?? []), entry]);
      return;
    }
    const next = this.apply(this.held(id), entry);
    if (next === 'gap') {
      this.queued.set(id, [entry]);
      this.reading.add(id);
      void this.read(entry, id);
      return;
    }
    this.store(id, next);
  }

  private held(id: string): ShownLog | undefined {
    return this.logs.find((item) => idOf(item.step, item.command) === id);
  }

  private apply(shown: ShownLog | undefined, entry: LiveLog): ShownLog | 'gap' {
    return isLogPart(entry) ? applyLogPart(shown, entry) : applyLogNote(shown, entry);
  }

  private store(id: string, next: ShownLog): void {
    this.logs = [...this.logs.filter((item) => idOf(item.step, item.command) !== id), next];
    this.changed(this.logs);
  }

  private async read(entry: LiveLog, id: string): Promise<void> {
    const mine = this.generation;
    const size = entry.command === undefined ? LIVE_LOG_BYTES : LIVE_CHECK_BYTES;
    const tail = await this.readTail(entry.key, entry.step, entry.command, size).catch(() => null);
    if (mine !== this.generation) {
      return;
    }
    const pending = this.queued.get(id) ?? [];
    this.queued.delete(id);
    this.reading.delete(id);
    if (!tail) {
      return;
    }
    let shown: ShownLog = shownFromTail(entry.key, entry.step, entry.command, tail.text, tail.from, tail.length);
    for (const message of pending) {
      const next = this.apply(shown, message);
      if (next === 'gap') {
        break;
      }
      shown = next;
    }
    this.store(id, shown);
  }
}
