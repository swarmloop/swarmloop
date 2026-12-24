import type { SessionSlot } from './input';
import type { SessionState } from '../limits/limits';
import type { WorkOwner } from '../../core/runtime/background-work';

/**
 * The session writes of one launch: one after another, so the last write is the last state.
 * A launch writes once for each chat its stream names, when it is stopped and when it ends.
 */
export class SessionWrites {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly chats = new Set<string>();

  constructor(
    private readonly slot: SessionSlot,
    private readonly work: WorkOwner,
  ) {}

  /** A stream line names a chat: queues the state only when this launch has not written that chat yet. */
  chatNamed(state: SessionState): void {
    if (state.chatId === null || this.chats.has(state.chatId)) {
      return;
    }
    this.queue(state);
  }

  /** Queues an intermediate state. A failure is caught so later writes still run. */
  queue(state: SessionState): void {
    this.remember(state);
    this.chain = this.work.track(this.chain.then(() => this.slot.save(state)).catch(() => undefined));
  }

  /** Writes the final state after every queued write; its own failure rejects. */
  write(state: SessionState): Promise<void> {
    this.remember(state);
    const written = this.work.track(this.chain.then(() => this.slot.save(state)));
    this.chain = written.catch(() => undefined);
    return written;
  }

  private remember(state: SessionState): void {
    if (state.chatId !== null) {
      this.chats.add(state.chatId);
    }
  }
}
