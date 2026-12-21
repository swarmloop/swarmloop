import type { SessionSlot } from './input';
import type { SessionState } from '../limits/limits';
import type { WorkOwner } from '../../core/runtime/background-work';

/** The session writes of one launch: one after another, so the last write is the last state. */
export class SessionWrites {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly slot: SessionSlot,
    private readonly work: WorkOwner,
  ) {}

  /** Queues an intermediate state. A failure is caught so later writes still run. */
  queue(state: SessionState): void {
    this.chain = this.work.track(this.chain.then(() => this.slot.save(state)).catch(() => undefined));
  }

  /** Writes the final state after every queued write; its own failure rejects. */
  write(state: SessionState): Promise<void> {
    const written = this.work.track(this.chain.then(() => this.slot.save(state)));
    this.chain = written.catch(() => undefined);
    return written;
  }

  /** Resolves when no write of this launch is running or queued. */
  settled(): Promise<void> {
    return this.work.settled();
  }
}
