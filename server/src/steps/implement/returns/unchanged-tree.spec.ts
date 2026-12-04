import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { recordReturnTree } from '../../../environment/checks/return-tree';
import type { RunEntity } from '../../../history/entities';
import { git } from '../../../testing/git-fixture';
import { unchangedSinceChecks } from './unchanged-tree';

const KEY = 'PROJ-1';
const run = { key: KEY } as unknown as RunEntity;

describe('unchangedSinceChecks', () => {
  let repo: string;
  let mounts: SandboxMount[];
  let stored: Map<string, string>;
  const documents = {
    latestBody: (_key: string, kind: string) => Promise.resolve(stored.get(kind) ?? null),
    putDocument: (_run: RunEntity, kind: string, body: string) => {
      stored.set(kind, body);
      return Promise.resolve();
    },
  };

  beforeEach(() => {
    stored = new Map();
    repo = mkdtempSync(join(tmpdir(), 'unchanged-tree-'));
    git(repo, ['init', '-b', 'main']);
    git(repo, ['config', 'user.email', 'dev@example.com']);
    git(repo, ['config', 'user.name', 'Dev']);
    writeFileSync(join(repo, 'kept.txt'), 'one\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'one']);
    mounts = [{ hostPath: repo, containerPath: '/work/repo' }];
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('is unchanged for a checks return until a file is written, then changed', async () => {
    await recordReturnTree(documents, run, mounts);
    const unchanged = unchangedSinceChecks(documents, KEY, '## checks\nlint failed', mounts);
    expect(await unchanged()).toBe(true);
    writeFileSync(join(repo, 'kept.txt'), 'two\n');
    expect(await unchanged()).toBe(false);
  });

  it('compares a visit that runs again with the tree of the return, not with the tree it opens on', async () => {
    await recordReturnTree(documents, run, mounts);
    writeFileSync(join(repo, 'kept.txt'), 'fixed before a usage limit\n');
    const again = unchangedSinceChecks(documents, KEY, '## checks\nlint failed', mounts);
    expect(await again()).toBe(false);
  });

  it('is never unchanged when no tree was stored for the return', async () => {
    const unchanged = unchangedSinceChecks(documents, KEY, '## checks\nlint failed', mounts);
    expect(await unchanged()).toBe(false);
  });

  it.each(['## code review\nfinding', '## pipeline\nresult: fail', null])(
    'is never unchanged for the return %j, also when the files are the stored ones',
    async (notes) => {
      await recordReturnTree(documents, run, mounts);
      expect(await unchangedSinceChecks(documents, KEY, notes, mounts)()).toBe(false);
    },
  );
});
