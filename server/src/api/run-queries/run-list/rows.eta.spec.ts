import 'reflect-metadata';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../../../contract/views/eta';
import { PhaseTimes } from '../../../core/output/phase-times';
import { Clock } from '../../../core/clock';
import { etaAfter } from '../../../eta/run-eta';
import { RunEtaStore } from '../../../history/kept-figures/run-eta.store';
import type { RunEntity } from '../../../history/entities';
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

  it('shows an epic the estimate stored on its own row, and a changed estimate of that row changes the row', () =>
    withApp(async (app) => {
      const runs = app.get(RunRepository);
      await runningRun(app, () => runs.openWaiting('epic-1', '/target'));
      await keep(app, 'epic-1', 30 * MIN);
      const etaOf = async () => (await freshView(app)).runs.find((row) => row.key === 'epic-1')?.eta?.leftMs ?? 0;

      const before = await etaOf();
      expect(before).toBeGreaterThan(29 * MIN);
      expect(before).toBeLessThanOrEqual(30 * MIN);

      await keep(app, 'epic-1', 20 * MIN);
      const after = await etaOf();
      expect(after).toBeGreaterThan(19 * MIN);
      expect(after).toBeLessThanOrEqual(20 * MIN);
    }));

  it('shows a changed estimate of an epic row in the update, with TAKES_LONGER as it is stored', () =>
    withApp(async (app) => {
      const runs = app.get(RunRepository);
      await runningRun(app, () => runs.openWaiting('epic-1', '/target'));
      await keep(app, 'epic-1', 20 * MIN);
      const rows = app.get(RunListRows);
      expect((await rows.read()).view.runs.find((row) => row.key === 'epic-1')?.eta?.leftMs).toBeGreaterThan(0);

      await keep(app, 'epic-1', TAKES_LONGER);
      const update = await rows.update(
        [{ kind: 'run', key: 'epic-1', columns: ['eta'] }],
        new PhaseTimes(app.get(Clock)),
      );

      expect(update.rows.find((row) => row.key === 'epic-1')?.eta).toEqual(TAKES_LONGER);
    }));
});
