import { Injectable } from '@nestjs/common';
import { untilHalted } from '../../../core/errors/halted-runs';

/**
 * The moves of each run that are in flight, in memory. A move of a run and a step of the same run never overlap: a
 * move is tracked from when it is sent until it ends, and a step start waits for the moves, then marks the run as
 * stepping until the step ends, so a move that arrives meanwhile does not move the tree under the visit.
 */
@Injectable()
export class RunMoves {
  private readonly inflight = new Map<string, Set<Promise<unknown>>>();
  private readonly steps = new Map<string, number>();

  /** Records the move's promise until it settles, success or failure, and returns the work. */
  track<T>(key: string, work: Promise<T>): Promise<T> {
    const moves = this.inflight.get(key) ?? new Set<Promise<unknown>>();
    this.inflight.set(key, moves);
    const ended = work.then(
      () => undefined,
      () => undefined,
    );
    moves.add(ended);
    void ended.then(() => {
      moves.delete(ended);
      if (moves.size === 0 && this.inflight.get(key) === moves) this.inflight.delete(key);
    });
    return work;
  }

  /**
   * Resolves once no move of this run is in flight, one tracked while it waits included. With a signal, rejects with its
   * reason as soon as the run halts, and the moves keep running for their own callers.
   */
  whenNoMove(key: string, signal?: AbortSignal): Promise<void> {
    const drained = this.drain(key);
    return signal ? untilHalted(drained, signal) : drained;
  }

  private async drain(key: string): Promise<void> {
    for (let moves = this.inflight.get(key); moves && moves.size > 0; moves = this.inflight.get(key)) {
      await Promise.all([...moves]);
    }
  }

  /**
   * Marks the run as stepping once no move of it is in flight: the last look at the moves and the mark have no await
   * between them, so a move tracked later always sees the mark and one tracked before it is always waited for. The
   * mark stays until the returned release is called, at the end of the step.
   */
  async beginStep(key: string, signal?: AbortSignal): Promise<() => void> {
    while (this.inflight.has(key)) await this.whenNoMove(key, signal);
    this.steps.set(key, (this.steps.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.steps.get(key) ?? 1) - 1;
      if (left === 0) this.steps.delete(key);
      else this.steps.set(key, left);
    };
  }

  /** True from the start of a step of this run to its end: a move of it waits as the run's pending rebase. */
  stepping(key: string): boolean {
    return this.steps.has(key);
  }
}
