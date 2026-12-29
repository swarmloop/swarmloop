import { untilStartedOrHalted } from '../../../core/errors/halted-runs';
import { haltSignal } from '../../../core/runtime/halt-scope';
import { KeyedQueue } from '../../../core/runtime/concurrency/keyed-queue';

/**
 * Gives one check at a time the use of an artifacts folder. Checks of one repository that write to the same folder run
 * one after another, so each keeps only its own files.
 */
export class ArtifactTurns {
  private readonly queue = new KeyedQueue({ owner: 'FolderTurns' });

  /**
   * Resolves when the folder's turn is the caller's, with the function that gives the turn back. It rejects when the
   * turns are closed, and when a halt ends the caller's wait first; then the turn, once it comes, is given back at once.
   */
  take(folder: string, signal: AbortSignal | undefined = haltSignal()): Promise<() => void> {
    const turn = new Promise<() => void>((resolve, reject) => {
      this.queue.run(folder, () => new Promise<void>((end) => resolve(() => end()))).catch(reject);
    });
    return untilStartedOrHalted(turn, signal, (end) => end());
  }

  /** Waits for the turns taken to be given back; a turn taken after it is refused. */
  close(): Promise<void> {
    return this.queue.close();
  }
}
