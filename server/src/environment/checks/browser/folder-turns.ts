import { KeyedQueue } from '../../../core/runtime/keyed-queue';

/**
 * Gives one check at a time the use of an artifacts folder. Checks of one repository that write to the same folder run
 * their browser part one after another, so each keeps only its own files.
 */
export class ArtifactTurns {
  private readonly queue = new KeyedQueue();

  inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
    return this.queue.run(folder, work);
  }
}
