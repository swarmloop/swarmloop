import { ConflictException } from '@nestjs/common';
import type { CommandEntity } from '../../history/entities';
import type { CommandRepository } from '../../history/commands/command.repository';
import { runBusy } from '../../history/commands/run-busy';
import { ERROR_CODES } from '../../contract/reasons/error-codes';

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

/** What callers wait for: the end of a command, from the executor of this process or from what an earlier one stored. */
export class CommandOutcomes {
  private readonly waiters = new Map<string, ((outcome: Outcome) => void)[]>();
  /** The commands the executor refused to start, with the refusal: a caller that waits later still gets it. */
  private readonly refused = new Map<string, unknown>();

  constructor(private readonly commands: CommandRepository) {}

  settle(id: string, outcome: Outcome): void {
    const waiting = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    waiting.forEach((resolve) => resolve(outcome));
  }

  /** Ends the waits on a command that will not run, now and for a caller that waits later; the command keeps its stored state. */
  refuse(id: string, error: unknown): void {
    this.refused.set(id, error);
    this.settle(id, { ok: false, error });
  }

  /** How many command ids have a caller waiting; an id keeps no waiter once its call has ended or failed. */
  pending(): number {
    return this.waiters.size;
  }

  /**
   * Waits for the executor, or reads what an earlier executor stored. The read of the stored command ends before this
   * returns its wait, and its failure is this call's failure. A failed read takes this call's waiter with it, and only that waiter.
   */
  async outcome(command: CommandEntity): Promise<Outcome> {
    let waiter: (outcome: Outcome) => void = () => undefined;
    const ended = new Promise<Outcome>((resolve) => {
      waiter = resolve;
      this.waiters.set(command.id, [...(this.waiters.get(command.id) ?? []), resolve]);
    });
    if (this.refused.has(command.id)) this.settle(command.id, { ok: false, error: this.refused.get(command.id) });
    try {
      const stored = await this.commands.find(command.id);
      if (stored?.state === 'succeeded' || stored?.state === 'failed' || stored?.state === 'superseded') {
        this.settle(
          command.id,
          stored.state === 'succeeded' ? this.storedValue(stored) : await this.storedError(stored),
        );
      }
    } catch (error) {
      this.forget(command.id, waiter);
      throw error;
    }
    return ended;
  }

  private forget(id: string, waiter: (outcome: Outcome) => void): void {
    const remaining = (this.waiters.get(id) ?? []).filter((waiting) => waiting !== waiter);
    if (remaining.length > 0) this.waiters.set(id, remaining);
    else this.waiters.delete(id);
  }

  private storedValue(stored: CommandEntity): Outcome {
    const result = JSON.parse(stored.result ?? 'null') as { value?: unknown } | null;
    return { ok: true, value: result?.value };
  }

  /** The error a command ended with. A refusal as busy keeps its code, so a reader of the stored outcome still sees it. */
  private async storedError(stored: CommandEntity): Promise<Outcome> {
    const result = JSON.parse(stored.result ?? 'null') as { error?: { message: string; code?: string } } | null;
    const key = result?.error?.code === ERROR_CODES.RUN_BUSY ? await this.commands.keyOf(stored) : null;
    if (key) return { ok: false, error: runBusy(key) };
    return { ok: false, error: new ConflictException(result?.error?.message ?? `the command is ${stored.state}`) };
  }
}
