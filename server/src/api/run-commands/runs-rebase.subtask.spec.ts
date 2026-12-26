import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { RunRebase } from '../../steps/run-rebase';
import { refusedAsBusy } from '../../history/commands/run-busy';
import { RunMoves } from '../../steps/shared/base-moves/run-moves';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { writeRunState } from '../../history/run-state';
import { remember, featureWorktree, git } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunRebaseService } from './run-rebase.service';

/** A done subtask on a feature branch that adds `src/field.ts`, and a base that moved on with `src/base.ts` or, when `clash`, with the same file. */
async function rebasedSubtask(
  key: string,
  clash: boolean,
  status = 'done',
  {
    step,
    pushed = true,
    reason,
    startDetached = jest.fn(),
  }: { step?: string; pushed?: boolean; reason?: string; startDetached?: jest.Mock } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-subtask-rebase-'));
  const { tree, clone } = featureWorktree(root, key);
  writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
  git(tree, ['add', 'src/field.ts']);
  git(tree, ['commit', '-m', 'field']);
  git(clone, ['switch', 'main']);
  writeFileSync(join(clone, 'src', clash ? 'field.ts' : 'base.ts'), 'export const base = 2;\n');
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'base']);
  git(clone, ['push', 'origin', 'main']);
  const app = await seededBoot(root, { startDetached });
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const run = await remember(runs, documents, key, step ?? (status === 'done' ? 'done' : 'pipeline'), status);
  if (reason) writeRunState(run, { status, currentStep: run.currentStep, reason: { code: reason, message: 'why' } });
  run.parentRunId = run.id;
  await storeRun(runs, run);
  await documents.putDocument(run, 'implementation', '- changed the field\n');
  if (pushed) git(tree, ['push', '-u', 'origin', `feature/${key}-ship-the-field`]);
  return { app, tree, runs, documents, flows: app.get(FlowRepository) };
}

describe('the rebase of a done subtask by its parent', () => {
  it('keeps its code review when the rebase leaves its own diff as it was: checks and CI run again', async () => {
    const { app, runs, flows } = await rebasedSubtask('proj-81', false);
    try {
      await app.get(RunRebase).rebase('proj-81', false, true);

      const fresh = await runs.findRun('proj-81');
      expect(fresh?.currentStep).toBe('checks');
      const rows = await flows.listFlows(fresh?.id ?? 0);
      expect(rows.at(-1)?.cause).toBe('rebase');
      const phases = JSON.parse(rows.at(-1)?.phases ?? '[]') as string[];
      expect(phases).toEqual(expect.arrayContaining(['checks', 'ci']));
      expect(phases).not.toContain('code-review');
    } finally {
      await app.close();
    }
  });

  it('goes back to the implement step when the rebase conflicts, so the review does not stand', async () => {
    const { app, runs } = await rebasedSubtask('proj-82', true);
    try {
      await app.get(RunRebase).rebase('proj-82', false, true);

      expect((await runs.findRun('proj-82'))?.currentStep).toBe('implement');
    } finally {
      await app.close();
    }
  });

  it.each([false, true])('leaves a failed subtask failed after the rebase (conflict: %s)', async (clash) => {
    const { app, runs } = await rebasedSubtask(`proj-8${clash ? 4 : 3}`, clash, 'failed');
    try {
      const next = await app.get(RunRebase).rebase(`proj-8${clash ? 4 : 3}`, false, true);

      const fresh = await runs.findRun(`proj-8${clash ? 4 : 3}`);
      expect(next).toBe('stay');
      expect(fresh?.status).toBe('failed');
      expect(fresh?.currentStep).toBe('pipeline');
    } finally {
      await app.close();
    }
  });

  it("sends a waiting subtask whose branch was never pushed on from its checks after its parent's rebase", async () => {
    const { app, runs, tree } = await rebasedSubtask('proj-87', false, 'waiting', {
      step: 'merge-request',
      pushed: false,
      reason: ERROR_CODES.STEP_FAILED,
    });
    try {
      const before = (await runs.findRun('proj-87'))?.generation ?? 0;

      const next = await app.get(RunRebase).rebase('proj-87', false, true);

      const fresh = await runs.findRun('proj-87');
      expect(next).toBe('start');
      expect(fresh?.currentStep).toBe('checks');
      expect(fresh?.generation).toBe(before + 1);
      expect(git(tree, ['ls-tree', '--name-only', 'HEAD', 'src/base.ts'])).toBe('src/base.ts');
    } finally {
      await app.close();
    }
  });

  it.each([false, true])('keeps a waiting subtask in its wait after the rebase (conflict: %s)', async (clash) => {
    const key = `proj-8${clash ? 6 : 5}`;
    const { app, runs, documents } = await rebasedSubtask(key, clash, 'waiting');
    try {
      const next = await app.get(RunRebase).rebase(key, false, true, false, true);

      const fresh = await runs.findRun(key);
      expect(next).toBe('stay');
      expect(fresh?.status).toBe('waiting');
      expect(fresh?.currentStep).toBe('pipeline');
      const pending = await documents.latestBody(key, 'rebase_conflict');
      expect(pending?.startsWith('pending') ?? false).toBe(clash);
    } finally {
      await app.close();
    }
  });
});

describe('the move of a subtask when the command of its parent runs', () => {
  const NOTE = 'rebased onto the epic after main moved on (web at abc)';

  it('keeps the head of a part whose step began since the move was sent, and queues the move with its note', async () => {
    const { app, tree, documents } = await rebasedSubtask('proj-88', false, 'running', { step: 'implement' });
    try {
      const head = git(tree, ['rev-parse', 'HEAD']);

      const moved = await app.get(RunRebaseService).rebase('proj-88', true, undefined, false, null, NOTE);

      expect(moved.status).toBe('working');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
      expect(await documents.latestBody('proj-88', 'pending_rebase')).toBe(NOTE);
    } finally {
      await app.close();
    }
  });

  it('keeps the head of a waiting part whose step began after its move was sent, and queues the move with its note', async () => {
    const { app, tree, documents } = await rebasedSubtask('proj-91', false, 'waiting');
    try {
      const head = git(tree, ['rev-parse', 'HEAD']);
      const release = await app.get(RunMoves).beginStep('proj-91');

      const moved = await app.get(RunRebaseService).rebase('proj-91', true, undefined, false, null, NOTE);
      release();

      expect(moved.status).toBe('waiting');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
      expect(await documents.latestBody('proj-91', 'pending_rebase')).toBe(NOTE);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['a person', undefined],
    ['the machine bringing main in', 'web at abc'],
  ])(
    "refuses %s's move of a waiting run whose step began, as a running run is, and keeps its head",
    async (_who, main) => {
      const { app, tree, documents } = await rebasedSubtask('proj-92', false, 'waiting');
      try {
        const head = git(tree, ['rev-parse', 'HEAD']);
        const release = await app.get(RunMoves).beginStep('proj-92');

        const refused = await app
          .get(RunRebaseService)
          .rebase('proj-92', false, main)
          .then(
            () => null,
            (error: unknown) => error,
          );
        release();

        expect(refusedAsBusy(refused)).toBe(true);

        expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
        expect(await documents.latestBody('proj-92', 'pending_rebase')).toBeNull();
      } finally {
        await app.close();
      }
    },
  );

  it('moves a part that waits for its merge and starts it on the moved tree', async () => {
    const startDetached = jest.fn().mockResolvedValue({ exitCode: 0, message: 'proj-89 started' });
    const { app, runs, tree } = await rebasedSubtask('proj-89', false, 'waiting', { startDetached });
    try {
      const moved = await app.get(RunRebaseService).rebase('proj-89', true, undefined, false, null, NOTE);

      expect(moved.status).toBe('started');
      expect((await runs.findRun('proj-89'))?.currentStep).toBe('checks');
      expect(git(tree, ['ls-tree', '--name-only', 'HEAD', 'src/base.ts'])).toBe('src/base.ts');
    } finally {
      await app.close();
    }
  });

  it('returns the run as started when its own drive is already in flight: that drive runs on the moved tree', async () => {
    const startDetached = jest
      .fn()
      .mockResolvedValue({ exitCode: 1, message: 'proj-90 is already running', code: ERROR_CODES.RUN_BUSY });
    const { app, tree } = await rebasedSubtask('proj-90', false, 'waiting', { startDetached });
    try {
      const moved = await app.get(RunRebaseService).rebase('proj-90', true, undefined, false, null, NOTE);

      expect(moved.status).toBe('started');
      expect(git(tree, ['ls-tree', '--name-only', 'HEAD', 'src/base.ts'])).toBe('src/base.ts');
    } finally {
      await app.close();
    }
  });
});
