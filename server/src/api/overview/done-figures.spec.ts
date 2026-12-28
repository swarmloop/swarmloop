import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { RunEntity } from '../../history/runs/run.entity';
import { RunRepository } from '../../history/runs/run.repository';
import { seedFinished } from '../../testing/finished-runs.spec-helpers';
import { meterDatabase } from '../database-meter.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { DoneFigures } from './done-figures';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-done-figures-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/** The figures of the given keys as the service reads them from the app's repositories. */
function figuresOf(app: App): DoneFigures {
  return new DoneFigures(app.get(RunRepository), app.get(FinalFiguresStore));
}

describe('DoneFigures', () => {
  it('takes the cost and returns of a run that is not done from the figures kept on its row, not from the logs', () =>
    withApp(async (app) => {
      await app.get(RunRepository).openWaiting('open-1', '/t');
      await seedCall(app.get(AgentCallRepository), { runKey: 'open-1', usd: 1 });
      await app.get(DataSource).getRepository(RunEntity).update({ key: 'open-1' }, { spentUsd: 7.25, returns: 4 });

      const answer = await figuresOf(app).of(['open-1', 'unknown']);

      expect(answer.get('open-1')).toEqual({ usd: 7.25, returns: 4, mergeRequest: null });
      expect(answer.get('unknown')).toEqual({ usd: 0, returns: 0, mergeRequest: null });
    }));

  it('carries the first merge request link of a done run, and none for a run without one', () =>
    withApp(async (app) => {
      const link = 'https://host/web/-/merge_requests/4';
      await seedFinished(app, 'with-link', { at: '2026-03-04T10:00:00.000Z', mergeRequest: link });
      await seedFinished(app, 'no-link', { at: '2026-03-02T10:00:00.000Z' });

      const answer = await figuresOf(app).of(['with-link', 'no-link']);

      expect(answer.get('with-link')?.mergeRequest).toBe(link);
      expect(answer.get('no-link')?.mergeRequest).toBeNull();
    }));

  it("takes the cost and returns of a done run from its row's columns, for an old stored row too: no log is read", () =>
    withApp(async (app) => {
      const meter = meterDatabase(app.get(DataSource));
      await seedFinished(app, 'done-1', { at: '2026-03-04T10:00:00.000Z', usd: 1.5, returns: 2 });
      const figures = figuresOf(app);
      const first = await figures.of(['done-1']);
      const old = JSON.stringify({
        usd: 99,
        elapsedMs: 0,
        durationMs: 1,
        returns: 9,
        mergeRequests: [],
        steps: [],
        waits: [],
      });
      await app.get(DataSource).getRepository(RunEntity).update({ key: 'done-1' }, { finalFigures: old });

      const second = await meter.measure(() => figures.of(['done-1']));

      expect(first.get('done-1')).toEqual({ usd: 1.5, returns: 2, mergeRequest: null });
      expect(second.result).toEqual(first);
      expect(second.sources.filter((source) => /loop_events|agent_exchanges/.test(source))).toEqual([]);
    }));
});
