/** What a connection's scope needs to know of a target to name its owner. */
interface OwnedTargetInfo {
  targetId: string;
  openerId?: string;
}

/**
 * What the connections of one relay know together: which connection owns a target, and which Target.createTarget
 * commands still wait for their reply. An owner is an opaque object, the scope of one connection.
 */
export class TargetOwners {
  /** Target id to its owner, kept for the relay's life: target ids are unique, so an ended connection's pages stay its own. */
  private readonly owners = new Map<string, object>();
  /** Per owner, the Target.createTarget commands sent upstream and not yet answered. */
  private readonly waiting = new Map<object, number>();
  private readonly listeners = new Set<() => void>();
  private changed = false;
  private announcing = false;

  /** The owner sent a Target.createTarget upstream. */
  createStarted(owner: object): void {
    this.waiting.set(owner, (this.waiting.get(owner) ?? 0) + 1);
  }

  /** The browser answered the owner's Target.createTarget: the target it made is the owner's, or null when it failed. */
  createEnded(owner: object, targetId: string | null): void {
    const left = (this.waiting.get(owner) ?? 0) - 1;
    if (left > 0) this.waiting.set(owner, left);
    else this.waiting.delete(owner);
    if (targetId !== null) this.claim(targetId, owner);
    this.changed = true;
  }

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

  /** Whether any Target.createTarget of the relay waits for its reply: a new target may be its page. */
  creating(): boolean {
    return this.waiting.size > 0;
  }

  /** The owner's connection ended: its waiting creates no longer hold back others, and its pages stay its own. */
  end(owner: object): void {
    this.waiting.delete(owner);
    this.changed = true;
  }

  /** The listener runs from announce when owners or waiting creates changed. Returns the way to remove it. */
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
