import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { featureWorktree } from '../../../testing/runs.spec-helpers';
import type { StepContext } from '../../step-core';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { worktreesFingerprint } from '../../shared/visits/gate';
import { staleGates } from './stale-gates';

describe('staleGates', () => {
  let root: string;
  let demo: { tree: string };
  let other: { tree: string };
  let stamp: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'stale-gates-'));
    demo = featureWorktree(root, 'PROJ-9');
    other = featureWorktree(root, 'PROJ-9', 'other');
    stamp = await worktreesFingerprint([demo.tree]);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A context whose pipeline ref is the stamp of the written repository only, and a read-only `other` repository. */
  function contextOf(): StepContext {
    const gate = async (_kind: string, fingerprint: string) => fingerprint === stamp;
    return {
      opened: { run: { id: 1, key: 'PROJ-9', parentRunId: null } },
      reread: async () => ['demo', 'other'],
      gate,
    } as unknown as StepContext;
  }

  const readOnlyOther = {
    written: async (_run: unknown, names: string[]) => names.filter((name) => name !== 'other'),
  } as unknown as RepositoryAccess;

  function edit(tree: string) {
    mkdirSync(join(tree, 'src'), { recursive: true });
    writeFileSync(join(tree, 'src', 'edit.ts'), 'export const edited = true;\n');
  }

  it('keeps the pipeline result when only the read-only repository changed', async () => {
    edit(other.tree);

    await expect(staleGates(contextOf(), root, [], readOnlyOther)).resolves.toBe(false);
  });

  it('makes the pipeline result stale when the written repository changed', async () => {
    edit(demo.tree);

    await expect(staleGates(contextOf(), root, [], readOnlyOther)).resolves.toBe(true);
  });
});
