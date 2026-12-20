import { DataSource } from 'typeorm';
import { EtaHistoryRepository, finishedRunOf } from './eta-history.repository';
import type { FigureRun, FinalFigures } from '../figures/final-figures';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { RunWaitLog } from '../waits/run-wait.log';
import { RunWaitEntity } from '../waits/run-wait.entity';
import { StepStatEntity } from './step-stat.entity';

const MERGED = JSON.stringify({ merged: { app: { sha: 'a', by: null, at: '2026-01-01T03:00:00.000Z', url: null } } });
const CLOSED = JSON.stringify({ closed: { repo: 'app', by: null, at: '2026-01-01T03:00:00.000Z' } });

describe('EtaHistoryRepository', () => {
  it('reads the newest finished runs of each kind with their visits, waits and merge time', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const source = db.app.get(DataSource);
      const patch = (key: string, set: Partial<RunEntity>) => source.getRepository(RunEntity).update({ key }, set);
      /** The wait log looks at a run once it changed; that must end before the run is made done by hand. */
      const open = async (key: string, target = '/t') => {
        const run = await runs.openWaiting(key, target);
        await db.app.get(RunWaitLog).idle();
        return run;
      };
      const plain = ['old', 'mid', 'new'];
      for (const [index, key] of plain.entries()) {
        await open(key);
        await patch(key, { status: 'done', createdAt: `2026-01-01T0${index}:00:00.000Z` });
      }
      const closed = await open('closed', '/t');
      await patch(closed.key, { status: 'done', mergeOutcome: CLOSED });
      const parent = await open('parent', '/t');
      await patch(parent.key, { status: 'running', epicAt: '2026-01-01T00:00:00.000Z' });
      const merged = await open('merged', '/t');
      await patch(merged.key, { status: 'done', parentRunId: parent.id, mergeOutcome: MERGED });
      const unmerged = await open('unmerged', '/t');
      await patch(unmerged.key, { status: 'done', parentRunId: parent.id });
      const newest = (await runs.findRun('new'))!;
      const stat = (step: string, stepStartedAt: string | null, finishedAt: string) =>
        source.getRepository(StepStatEntity).insert({
          runId: newest.id,
          step,
          attempt: 1,
          startedAt: '2026-01-01T02:00:00.000Z',
          stepStartedAt,
          finishedAt,
          durationMs: 1,
          status: 'done',
        });
      await stat('implement', '2026-01-01T02:10:00.000Z', '2026-01-01T02:20:00.000Z');
      await stat('implement', '2026-01-01T02:10:00.000Z', '2026-01-01T02:30:00.000Z');
      await stat('research', null, '2026-01-01T02:05:00.000Z');
      await source.getRepository(RunWaitEntity).insert({
        runId: newest.id,
        kind: 'person',
        code: 'NEEDS_ANSWERS',
        startedAt: '2026-01-01T02:11:00.000Z',
        endedAt: '2026-01-01T02:12:00.000Z',
      });

      const found = await db.app.get(EtaHistoryRepository).finishedRuns(2);
      const plainRuns = found.filter((run) => run.kind === 'plain');
      expect(plainRuns.map((run) => run.id)).toEqual(
        [newest.id, (await runs.findRun('mid'))!.id].sort((a, b) => b - a),
      );
      expect(found.filter((run) => run.kind === 'subtask').map((run) => run.id)).toEqual([merged.id]);
      expect(found.filter((run) => run.kind === 'epic')).toEqual([]);
      expect(found.find((run) => run.id === merged.id)?.mergedAt).toBe('2026-01-01T03:00:00.000Z');
      const full = found.find((run) => run.id === newest.id)!;
      expect(full.steps).toEqual([
        { step: 'implement', enteredAt: '2026-01-01T02:10:00.000Z', lastFinishedAt: '2026-01-01T02:30:00.000Z' },
        { step: 'research', enteredAt: '2026-01-01T02:00:00.000Z', lastFinishedAt: '2026-01-01T02:05:00.000Z' },
      ]);
      expect(full.waits).toEqual([{ from: '2026-01-01T02:11:00.000Z', to: '2026-01-01T02:12:00.000Z' }]);
      expect(found.some((run) => run.id === closed.id)).toBe(false);

      await stat('review', null, '2026-01-01T02:40:00.000Z');
      const again = (await db.app.get(EtaHistoryRepository).finishedRuns(2)).find((run) => run.id === newest.id)!;
      expect(again.steps).toEqual(full.steps);
    } finally {
      await db.close();
    }
  });
});

describe('finishedRunOf', () => {
  const figures = { steps: [], waits: [] } as unknown as FinalFigures;
  const row = (extra: Partial<FigureRun>): FigureRun =>
    ({
      id: 1,
      key: 'run-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      parentRunId: null,
      epicAt: null,
      backlogId: null,
      mergeOk: false,
      mergeOutcome: MERGED,
      ...extra,
    }) as FigureRun;

  it('ends a backlog task at its merge into main', () => {
    expect(finishedRunOf('plain', row({ backlogId: 7 }), figures).mergedAt).toBe('2026-01-01T03:00:00.000Z');
  });

  it('ends a backlog task that a person gave the OK for at its last finished step, so the wait for the OK is left out', () => {
    expect(finishedRunOf('plain', row({ backlogId: 7, mergeOk: true }), figures).mergedAt).toBeNull();
  });

  it('ends a subtask at its merge into its epic', () => {
    expect(finishedRunOf('subtask', row({ parentRunId: 3 }), figures).mergedAt).toBe('2026-01-01T03:00:00.000Z');
  });

  it('gives a run a person merges no merge time, so it ends at its last finished step', () => {
    expect(finishedRunOf('plain', row({}), figures).mergedAt).toBeNull();
  });
});
