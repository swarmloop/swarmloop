import { lstat, readFile } from 'fs/promises';
import { join, resolve } from 'path';
import { Worker } from 'worker_threads';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { HandOverMessage, HandOverRequest } from './hand-over-thread';

/** Reuses a hand-over until Git rewrites the index, the directory is replaced, or the container user changes. */
export class SandboxOwnership {
  private readonly completed = new Map<string, string>();
  private readonly pending = new Map<string, Promise<number>>();

  constructor(private readonly hand: typeof handToSandbox = handToSandbox) {}

  /** The number of entries it handed over. */
  async prepare(mounts: SandboxMount[], uid: number): Promise<number> {
    let handed = 0;
    for (const mount of mounts) {
      if (!mount.readonly && mount.volumeSubpath) {
        handed += await this.prepareTree(mount.hostPath, uid);
      }
    }
    return handed;
  }

  private async prepareTree(path: string, uid: number): Promise<number> {
    while (this.pending.has(path)) {
      await this.pending.get(path);
    }
    const work = this.handIfChanged(path, uid);
    this.pending.set(path, work);
    try {
      return await work;
    } finally {
      this.pending.delete(path);
    }
  }

  private async handIfChanged(path: string, uid: number): Promise<number> {
    const stamp = await ownershipStamp(path, uid);
    if (this.completed.get(path) === stamp) {
      return 0;
    }
    const handed = await this.hand(path, uid);
    this.completed.set(path, await ownershipStamp(path, uid));
    return handed;
  }
}

/** The index is replaced by checkout/reset/rebase, including when HEAD does not change. No dependency traversal. */
async function ownershipStamp(path: string, uid: number): Promise<string> {
  const root = await lstat(path);
  let gitDir = join(path, '.git');
  try {
    if (!(await lstat(gitDir)).isDirectory()) {
      const pointer = await readFile(gitDir, 'utf8');
      gitDir = resolve(path, pointer.replace(/^gitdir:\s*/, '').trim());
    }
    const index = await lstat(join(gitDir, 'index'));
    return `${uid}:${root.dev}:${root.ino}:${root.uid}:${index.ino}:${index.ctimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return `${uid}:${root.dev}:${root.ino}:${root.uid}:${root.ctimeMs}`;
  }
}

function startHandOverThread(request: HandOverRequest): Worker {
  return new Worker(join(__dirname, 'hand-over-thread.js'), { workerData: request });
}

/**
 * Gives every entry of the tree that the uid does not own to that uid in a worker thread, so a container running as it
 * can write and the server's main loop is not held. Symlinks are handed over but never followed.
 * Returns how many entries it handed over, and the thread has ended when it returns.
 */
export async function handToSandbox(
  path: string,
  uid: number,
  start: (request: HandOverRequest) => Worker = startHandOverThread,
): Promise<number> {
  const thread = start({ path, uid });
  let ending = false;
  try {
    return await new Promise<number>((resolve, reject) => {
      thread.on('message', (message: HandOverMessage) =>
        'error' in message ? reject(new Error(message.error)) : resolve(message.handed),
      );
      thread.on('error', reject);
      thread.on('exit', () => {
        if (!ending) reject(new Error('The hand-over thread ended before it answered'));
      });
    });
  } finally {
    ending = true;
    await thread.terminate();
  }
}
