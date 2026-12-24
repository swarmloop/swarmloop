import { mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'fs';
import { mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { Worker } from 'worker_threads';
import { threadScriptFromSource } from '../thread-source.spec-helpers';
import type { HandOverRequest } from './hand-over-thread';
import { walkTree } from './hand-over-walk';
import { handToSandbox, SandboxOwnership } from './owner';

describe('handToSandbox', () => {
  const own = process.getuid?.() ?? 0;

  /** The hand-over thread from its source; the specs run as a user that cannot give a file away, so its lchown does nothing. */
  function startFromSource(request: HandOverRequest): Worker {
    const script = "require('fs/promises').lchown = async () => undefined;\n";
    return new Worker(script + threadScriptFromSource(__dirname, 'hand-over-thread.ts'), {
      eval: true,
      workerData: request,
    });
  }

  function tree(): string {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-owner-'));
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'file.txt'), 'x');
    const outside = mkdtempSync(join(tmpdir(), 'swarmloop-outside-'));
    writeFileSync(join(outside, 'secret'), 'x');
    symlinkSync(outside, join(root, 'link'));
    return root;
  }

  it('hands over the entries of the tree and not what its symlinks lead to', async () => {
    const root = tree();
    const walked = await walkTree(root, own + 1, async () => undefined);
    expect(walked).toContain(join(root, 'link'));
    expect(walked).toContain(join(root, 'sub', 'file.txt'));
    expect(walked.some((path) => path.endsWith('secret'))).toBe(false);
  });

  it('tells how many entries the thread handed over, the same as walkTree', async () => {
    const root = tree();
    const walked = await walkTree(root, own + 1, async () => undefined);
    expect(await handToSandbox(root, own + 1, startFromSource)).toBe(walked.length);
  });

  it('rejects with the error for a missing root', async () => {
    const root = tree();
    await expect(handToSandbox(join(root, 'missing'), own + 1, startFromSource)).rejects.toThrow('ENOENT');
  });

  it('reuses a hand-over across parallel launches until Git changes or the uid changes', async () => {
    const root = tree();
    const gitDir = join(root, 'metadata');
    mkdirSync(gitDir);
    writeFileSync(join(root, '.git'), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, 'index'), 'old');
    const owner = new SandboxOwnership((path, uid) => handToSandbox(path, uid, startFromSource));
    const mounts = [{ hostPath: root, containerPath: '/work', volume: 'worktrees', volumeSubpath: 'run/repo' }];
    const [first, second] = await Promise.all([owner.prepare(mounts, own + 1), owner.prepare(mounts, own + 1)]);
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(0);
    await expect(owner.prepare(mounts, own + 1)).resolves.toBe(0);

    // Atomic replacement is how Git updates the index, including a reset to the same HEAD.
    writeFileSync(join(gitDir, 'new-index'), 'new');
    renameSync(join(gitDir, 'new-index'), join(gitDir, 'index'));
    await expect(owner.prepare(mounts, own + 1)).resolves.toBeGreaterThan(0);
    await expect(owner.prepare(mounts, own + 2)).resolves.toBeGreaterThan(0);
  });

  describe('a tree of 100,000 entries', () => {
    const entries = 100_000;
    const folders = 399;
    let bigRoot = '';

    beforeAll(async () => {
      // The thread's script is compiled here, so the timing below measures the hand-over and not the compile.
      threadScriptFromSource(__dirname, 'hand-over-thread.ts');
      bigRoot = mkdtempSync(join(tmpdir(), 'swarmloop-big-'));
      const files = entries - 1 - folders;
      for (let folder = 0; folder < folders; folder++) {
        const dir = join(bigRoot, `folder-${folder}`);
        await mkdir(dir);
        const count = Math.floor(files / folders) + (folder < files % folders ? 1 : 0);
        await Promise.all(Array.from({ length: count }, (_, file) => writeFile(join(dir, `file-${file}`), '')));
      }
    });

    afterAll(async () => {
      await rm(bigRoot, { recursive: true, force: true });
    });

    it('keeps the main loop on time while 100,000 entries are handed over', async () => {
      const delay = monitorEventLoopDelay({ resolution: 10 });
      delay.enable();
      const handed = await handToSandbox(bigRoot, own + 1, startFromSource).finally(() => delay.disable());
      expect(handed).toBe(entries);
      expect(delay.max / 1e6).toBeLessThan(100);
    });
  });
});
