import 'reflect-metadata';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Subtask } from '../../../contract/steps/subtask';
import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../../../contract/views/eta';
import { PhaseTimes } from '../../../core/output/phase-times';
import { Clock } from '../../../core/clock';
import { etaAfter } from '../../../eta/run-eta';
import { seedFor } from '../../../eta/seed';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { RunEtaStore } from '../../../history/kept-figures/run-eta.store';
import { RunRepository } from '../../../history/runs/run.repository';
import { writeRunState } from '../../../history/run-state';
import { freshView } from './rows.spec-helpers';
import { RunListRows } from './rows';
import { seededBoot } from '../../runs-boot.spec-helpers';

const MIN = 60_000;

async function withApp(body: (app: Awaited<ReturnType<typeof seededBoot>>) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-run-list-eta-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

async function runningRun(
  app: Awaited<ReturnType<typeof seededBoot>>,
  open: () => Promise<RunEntity>,
  status = 'running',
): Promise<RunEntity> {
  const run = await open();
  writeRunState(run, { status, currentStep: 'implement' });
  return storeRun(app.get(RunRepository), run);
}

/** Stores the estimate of a run on its row, as the keeper does: a time left from now, or one with none. */
async function keep(app: Awaited<ReturnType<typeof seededBoot>>, key: string, eta: number | RunEta): Promise<void> {
  const run = (await app.get(RunRepository).findRun(key))!;
  const stored = typeof eta === 'number' ? etaAfter(eta, new Date(app.get(Clock).now()).toISOString()) : eta;
  await app.get(RunEtaStore).keep(run, stored);
}

const task = (id: string, depends: string[], status: Subtask['status']): Subtask => ({
  id,
  title: `Task ${id}`,
  description: '',
  depends,
  files: [],
  proof: '',
  status,
});

describe('run list eta', () => {
  it('shows the estimate stored on the run, counted down to now, and none for a run with none', () =>
    withApp(async (app) => {
      const runs = app.get(RunRepository);
      await runningRun(app, () => runs.openWaiting('working-1', '/target'));
      await runningRun(app, () => runs.openWaiting('done-1', '/target'), 'done');
      const asking = await runs.openWaiting('asking-1', '/target');
      writeRunState(asking, { status: 'waiting', currentStep: 'research' });
      await storeRun(runs, asking);
      await keep(app, 'working-1', 20 * MIN);
      await keep(app, 'asking-1', WAITS_FOR_YOU);

      const rows = new Map((await freshView(app)).runs.map((row) => [row.key, row]));
      const eta = rows.get('working-1')?.eta;
      expect(eta?.leftMs).toBeGreaterThan(0);
      expect(eta?.leftMs).toBeLessThanOrEqual(20 * MIN);
      expect(eta?.doneAt).toBe(JSON.parse((await runs.findRun('working-1'))!.eta!).doneAt);
      expect(rows.get('asking-1')?.eta).toEqual(WAITS_FOR_YOU);
      expect(rows.get('done-1')?.eta).toBeUndefined();
    }));

  it('gives an epic parent the estimate of its tasks from their stored estimates, and it falls when a task merges', () =>
    withApp(async (app) => {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runningRun(app, () => runs.openWaiting('epic-1', '/target'));
      const plan = (first: Subtask['status']) => JSON.stringify([task('a', [], first), task('b', ['a'], 'running')]);
      await documents.putDocument(parent, SUBTASKS_KIND, plan('running'));
      await runningRun(app, async () => runs.openSubtask('epic-1-a', parent.id, 'a'));
      await runningRun(app, async () => runs.openSubtask('epic-1-b', parent.id, 'b'));
      await keep(app, 'epic-1', 5 * MIN);
      await keep(app, 'epic-1-a', 10 * MIN);
      await keep(app, 'epic-1-b', 20 * MIN);
      const etaOf = async () => (await freshView(app)).runs.find((row) => row.key === 'epic-1')?.eta?.leftMs ?? 0;

      const before = await etaOf();
      expect(before).toBeGreaterThan(30 * MIN);
      expect(before).toBeLessThanOrEqual(30 * MIN + seedFor('implement-improve'));

      await documents.putDocument(parent, SUBTASKS_KIND, plan('merged'));
      const after = await etaOf();
      // The merged task's 10 minutes are gone; the seconds between the two reads count down too.
      expect(before - after).toBeGreaterThan(9 * MIN);
      expect(before - after).toBeLessThan(11 * MIN);
    }));

  it('says an epic takes longer than usual when a task on its longest chain does, and a changed estimate of a task changes the rows', () =>
    withApp(async (app) => {
      const runs = app.get(RunRepository);
      const parent = await runningRun(app, () => runs.openWaiting('epic-1', '/target'));
      await app
        .get(DocumentRepository)
        .putDocument(parent, SUBTASKS_KIND, JSON.stringify([task('a', [], 'running'), task('b', ['a'], 'running')]));
      await runningRun(app, async () => runs.openSubtask('epic-1-a', parent.id, 'a'));
      await runningRun(app, async () => runs.openSubtask('epic-1-b', parent.id, 'b'));
      await keep(app, 'epic-1', 5 * MIN);
      await keep(app, 'epic-1-a', 10 * MIN);
      await keep(app, 'epic-1-b', 20 * MIN);
      const rows = app.get(RunListRows);
      expect((await rows.read()).view.runs.find((row) => row.key === 'epic-1')?.eta?.leftMs).toBeGreaterThan(0);

      await keep(app, 'epic-1-a', TAKES_LONGER);
      const update = await rows.update(
        [{ kind: 'run', key: 'epic-1-a', columns: ['eta'] }],
        new PhaseTimes(app.get(Clock)),
      );

      const byKey = new Map(update.rows.map((row) => [row.key, row]));
      expect(byKey.get('epic-1-a')?.eta).toEqual(TAKES_LONGER);
      expect(byKey.get('epic-1')?.eta).toEqual(TAKES_LONGER);
    }));
});
