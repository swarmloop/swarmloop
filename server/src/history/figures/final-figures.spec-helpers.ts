import { DataSource } from 'typeorm';
import type { repositoryDatabase } from '../repository.spec-helpers';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { seedCall } from '../agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../documents/document.repository';
import { EventRepository } from '../documents/event.repository';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { StepStatEntity } from '../stats/step-stat.entity';
import { RunWaitEntity } from '../waits/run-wait.entity';

export type FiguresDatabase = Awaited<ReturnType<typeof repositoryDatabase>>;

/** Marks a stored run done, as a finished one is left, without the state writer. */
export async function markDone(
  db: FiguresDatabase,
  key: string,
  doneAt = '2026-01-01T05:00:00.000Z',
): Promise<RunEntity> {
  await db.app.get(DataSource).getRepository(RunEntity).update({ key }, { status: 'done', doneAt });
  return (await db.app.get(RunRepository).findRun(key)) as RunEntity;
}

/** Spend, returns, a merge request, two visits and a wait of the run `key`, and the run marked done. */
export async function seedFinishedRun(db: FiguresDatabase, key: string, usd: number): Promise<RunEntity> {
  await seedUnfinishedRun(db, key, usd);
  return markDone(db, key);
}

/**
 * The same seeding, with the run not yet done. Its writes queue background work that reads the run later, so a caller
 * that needs that work over before the run is done awaits `backgroundWork.settled()` and then calls `markDone`.
 */
export async function seedUnfinishedRun(db: FiguresDatabase, key: string, usd: number): Promise<RunEntity> {
  const run = await db.app.get(RunRepository).openWaiting(key, '/t');
  await seedCall(db.app.get(AgentCallRepository), { runKey: key, usd });
  await db.app.get(EventRepository).recordLoop(run, 'review', 1, 'a finding');
  await db.app.get(EventRepository).recordLoop(run, 'merge-watch', 1, 'waiting for the merge');
  await db.app
    .get(DocumentRepository)
    .putDocument(
      run,
      'merge_request',
      `project: web\niid: 4\nurl: https://host/web/-/merge_requests/4\ndraft: false\n`,
    );
  const stats = db.app.get(DataSource).getRepository(StepStatEntity);
  const stat = (step: string, startedAt: string, finishedAt: string) =>
    stats.insert({
      runId: run.id,
      step,
      attempt: 1,
      startedAt,
      stepStartedAt: null,
      finishedAt,
      durationMs: 60_000,
      status: 'done',
    });
  await stat('implement', '2026-01-01T02:00:00.000Z', '2026-01-01T02:10:00.000Z');
  await stat('review', '2026-01-01T02:10:00.000Z', '2026-01-01T02:20:00.000Z');
  await db.app.get(DataSource).getRepository(RunWaitEntity).insert({
    runId: run.id,
    kind: 'person',
    code: 'NEEDS_ANSWERS',
    startedAt: '2026-01-01T02:11:00.000Z',
    endedAt: '2026-01-01T02:12:00.000Z',
  });
  return run;
}
