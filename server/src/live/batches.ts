import { Logger } from '@nestjs/common';
import { markEntered } from '../core/output/entered-marks';
import type { WorkOwner } from '../core/runtime/background-work';
import type { BacklogChange, LiveChange } from './change';

/** What one batch window heard: the run changes, the keys whose run spent in flight, and the backlog changes. */
export interface LiveBatch {
  changes: LiveChange[];
  /** The runs whose in-flight spend moved: nothing is stored, so only the run rows and the run's own page follow it. */
  spent: string[];
  backlogChanges: BacklogChange[];
}

/** Changes and spends within this window are published as one batch. */
const BATCH_MS = 100;

/**
 * Collects changes into batches and publishes one batch at a time. The window starts at the first change; when it
 * ends while a publish still runs, the batch waits for that publish, and the changes that came meanwhile are the next
 * batch. A backlog change starts the window too, since it can accept a milestone and move the Overview's scopes.
 */
export class LiveBatches {
  private batch: LiveChange[] = [];
  /** Keys whose in-flight spend moved in this batch. */
  private readonly spent = new Set<string>();
  private backlogBatch: BacklogChange[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly logger = new Logger(LiveBatches.name);
  private publishing = false;
  /** True when a window ended while a publish ran: the batch starts when that publish ends. */
  private waiting = false;

  constructor(
    private readonly publish: (batch: LiveBatch) => Promise<void>,
    private readonly work: WorkOwner,
  ) {}

  add(change: LiveChange): void {
    this.batch.push(change);
    this.open();
  }

  addSpend(key: string): void {
    this.spent.add(key);
    this.open();
  }

  addBacklog(change: BacklogChange): void {
    this.backlogBatch.push(change);
    this.open();
  }

  /** Drops what is collected and stops the pending start; a publish that already runs is the work owner's to wait for. */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.waiting = false;
    this.batch = [];
    this.backlogBatch = [];
    this.spent.clear();
  }

  private open(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.windowEnded();
    }, BATCH_MS);
  }

  private windowEnded(): void {
    if (this.publishing) {
      this.waiting = true;
      return;
    }
    void this.work.track(this.start());
  }

  private async start(): Promise<void> {
    const changes = this.batch;
    const backlogChanges = this.backlogBatch;
    const spent = [...this.spent];
    this.batch = [];
    this.backlogBatch = [];
    this.spent.clear();
    this.waiting = false;
    // A window that a change started while this batch waited is served by it: its timer has nothing left to publish.
    clearTimeout(this.timer);
    this.timer = undefined;
    markEntered(`live update ${[...new Set([...changes.map((change) => change.key), ...spent])].join(', ')}`);
    this.publishing = true;
    try {
      await this.publish({ changes, spent, backlogChanges });
    } catch (error) {
      this.logger.error(error instanceof Error ? error.message : 'live update failed');
    } finally {
      this.publishing = false;
      if (this.waiting) {
        void this.work.track(this.start());
      }
    }
  }
}
