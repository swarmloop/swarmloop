import { KeyedQueue } from '../../../core/runtime/keyed-queue';

/**
 * Gives one check at a time the use of an artifacts folder. Checks of one repository that write to the same folder run
 * their browser part one after another, so each keeps only its own files.
 */
export class ArtifactTurns {
  private readonly queue = new KeyedQueue({ owner: 'FolderTurns' });

  /**
   * Resolves when the folder's turn is the caller's, with the function that gives the turn back. It rejects when the
   * turns are closed.
   */
  take(folder: string): Promise<() => void> {
    return new Promise((resolve, reject) => {
      this.queue.run(folder, () => new Promise<void>((end) => resolve(() => end()))).catch(reject);
    });
  }

  /** Waits for the turns taken to be given back; a turn taken after it is refused. */
  close(): Promise<void> {
    return this.queue.close();
  }
}
