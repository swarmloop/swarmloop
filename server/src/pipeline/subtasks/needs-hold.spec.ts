import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { PartNeedsHold } from './needs-hold';

const task = (id: string, status: Subtask['status'], depends: string[] = []): Subtask => ({
  id,
  title: `Task ${id}`,
  description: '',
  depends,
  files: [],
  proof: '',
  status,
});

/** The part `a` of an epic whose tasks are `a` and `b`, with the needs `needs` stored on it. */
async function setup(needs: string, part = true, bStatus: Subtask['status'] = 'running') {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-needs-hold-')));
  const runs = app.get(RunRepository);
  const run = await save(runs, 'proj-1', 'implement', 'running');
  if (part) {
    const epic = await save(runs, 'proj-0', 'implement', 'running');
    run.parentRunId = epic.id;
    run.taskId = 'a';
    await storeRun(runs, run);
    const tasks = [task('a', 'running'), task('b', bStatus), task('c', 'running')];
    await app.get(DocumentRepository).putDocument(epic, SUBTASKS_KIND, `${JSON.stringify(tasks)}\n`);
  }
  await app.get(DocumentRepository).putDocument(run, ARTIFACTS.needs.kind, needs);
  const state = async () => {
    const found = (await runs.findRun(run.key))!;
    return { status: found.status, reason: storedState(found).reason?.code };
  };
  const needsBody = async () => (await app.get(DocumentRepository).latestBody(run.key, ARTIFACTS.needs.kind)) ?? '';
  return { app, hold: new PartNeedsHold(runs, app.get(DocumentRepository)), state, needsBody };
}

describe('PartNeedsHold', () => {
  it.each(['machine', 'planner'] as const)('holds a part that holds needs for a start by %s', async (by) => {
    const { app, hold, state } = await setup('needs:\n- b: the writers\n- c: the readers\n');
    try {
      expect(await hold.holdOnNeeds('proj-1', by)).toBe(
        'waiting for Task b (the writers); waiting for Task c (the readers)',
      );
      expect(await state()).toEqual({ status: 'waiting', reason: ERROR_CODES.SUBTASK_WAITING });
    } finally {
      await app.close();
    }
  });

  it('holds nothing for a person and clears the needs its start leaves behind, so a later start is not held by them', async () => {
    const { app, hold, state, needsBody } = await setup('needs:\n- b: the writers\n');
    try {
      expect(await hold.holdOnNeeds('proj-1', 'person')).toBeNull();
      expect(await needsBody()).toBe('');
      expect(await hold.holdOnNeeds('proj-1', 'machine')).toBeNull();
      expect((await state()).status).toBe('running');
    } finally {
      await app.close();
    }
  });

  it('holds nothing for needs that are no wait for open siblings: a merged sibling, an unknown task', async () => {
    const merged = await setup('needs:\n- b: the writers\n', true, 'merged');
    const unknown = await setup('needs:\n- zzz: something\n');
    try {
      expect(await merged.hold.holdOnNeeds('proj-1', 'machine')).toBeNull();
      expect(await unknown.hold.holdOnNeeds('proj-1', 'machine')).toBeNull();
      expect(await merged.needsBody()).toContain('b: the writers');
      expect((await merged.state()).status).toBe('running');
      expect((await unknown.state()).status).toBe('running');
    } finally {
      await merged.app.close();
      await unknown.app.close();
    }
  });

  it('holds nothing for a part with no needs and a run that is no part', async () => {
    const withNeeds = await setup('needs:\n- b: the writers\n');
    const without = await setup('');
    const alone = await setup('needs:\n- b: the writers\n', false);
    try {
      expect(await without.hold.holdOnNeeds('proj-1', 'machine')).toBeNull();
      expect(await alone.hold.holdOnNeeds('proj-1', 'machine')).toBeNull();
      expect(await withNeeds.hold.holdOnNeeds('missing', 'machine')).toBeNull();
      for (const found of [without, alone]) expect((await found.state()).status).toBe('running');
      expect((await withNeeds.state()).status).toBe('running');
    } finally {
      await withNeeds.app.close();
      await without.app.close();
      await alone.app.close();
    }
  });
});
