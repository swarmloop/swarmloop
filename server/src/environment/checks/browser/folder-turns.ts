/**
 * Gives one check at a time the use of an artifacts folder. Checks of one repository that write to the same folder run
 * their browser part one after another, so each keeps only its own files.
 */
export class ArtifactTurns {
  private readonly tails = new Map<string, Promise<void>>();

  async inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
    const done = (this.tails.get(folder) ?? Promise.resolve()).then(work);
    const tail = done.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(folder, tail);
    try {
      return await done;
    } finally {
      if (this.tails.get(folder) === tail) {
        this.tails.delete(folder);
      }
    }
  }
}
