/** What a connection's scope needs to know of a target to name its owner. */
interface OwnedTargetInfo {
  targetId: string;
  openerId?: string;
}

/**
 * What the connections of one relay know together: which connection owns a target. An owner is an opaque object, the
 * scope of one connection.
 */
export class TargetOwners {
  /** Target id to its owner, kept for the relay's life: target ids are unique, so an ended connection's pages stay its own. */
  private readonly owners = new Map<string, object>();
  private readonly listeners = new Set<() => void>();
  private changed = false;
  private announcing = false;

  /** The target is the owner's, unless it has an owner already. */
  claim(targetId: string, owner: object): void {
    if (this.owners.has(targetId)) return;
    this.owners.set(targetId, owner);
    this.changed = true;
  }

  /** The owner of the target, or of the page that opened it (the target is then recorded as its too), or undefined. */
  ownerOf(info: OwnedTargetInfo): object | undefined {
    const own = this.owners.get(info.targetId);
    if (own !== undefined || info.openerId === undefined) return own;
    const opener = this.owners.get(info.openerId);
    if (opener !== undefined) this.claim(info.targetId, opener);
    return opener;
  }

  /** The listener runs from announce when owners changed. Returns the way to remove it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Tells every listener of a change, and of the changes the listeners make; a call from inside a listener returns at once. */
  announce(): void {
    if (this.announcing) return;
    this.announcing = true;
    try {
      while (this.changed) {
        this.changed = false;
        for (const listener of [...this.listeners]) listener();
      }
    } finally {
      this.announcing = false;
    }
  }
}
