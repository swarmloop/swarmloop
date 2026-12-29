import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { featureWorktree } from '../../../testing/runs.spec-helpers';
import type { StepContext } from '../../step-core';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { RebasedPublisher } from '../../shared/publishing/rebased-publisher';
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
    stamp = await stampOf();
  });

  /** The stamp the publisher writes over the run's trees, read from the document it stamps. */
  async function stampOf(): Promise<string> {
    let stamped = '';
    const documents = {
      stampLatest: async (_run: unknown, _kind: string, written: { fingerprint: string }) => {
        stamped = written.fingerprint;
      },
    };
    const publisher = new RebasedPublisher({ documents } as never, {} as never, {} as never, readOnlyOther);
    await publisher.stampRefs({ id: 1, key: 'PROJ-9', parentRunId: null } as never, [
      { repo: 'demo', path: demo.tree },
      { repo: 'other', path: other.tree },
    ]);
    return stamped;
  }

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
