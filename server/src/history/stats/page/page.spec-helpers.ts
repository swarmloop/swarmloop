import { DataSource } from 'typeorm';
import { REASON } from '../../../contract/states/run-state';
import type { ServerStallKind } from '../../../contract/states/server-stall';
import { RunEntity } from '../../entities';
import { addToQuarter, NO_SPLIT } from '../../kept-figures/figure-writes';
import type { repositoryDatabase } from '../../repository.spec-helpers';
import { ServerStallEntity } from '../../waits/server-stall.entities';

export type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

const MERGED = JSON.stringify({ merged: {} });
export const NOT_STARTED = JSON.stringify({
  code: REASON.notStarted,
  message: 'm',
  on: 'backlog',
  since: '2026-11-01T00:00:00.000Z',
});

/** A run that is done and merged unless `extra` says otherwise; its time is the one it started at. */
export function run(key: string, createdAt: string, extra: Partial<RunEntity> = {}): RunEntity {
  return {
    key,
    status: 'done',
    state: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
    mergeOutcome: MERGED,
    spentUsd: 0,
    subtasksUsd: 0,
    returns: 0,
    subtasksReturns: 0,
    activeMs: 0,
    subtasksActiveMs: 0,
    ...extra,
  } as RunEntity;
}

/**
 * The fixed history of the window of 5 November 2026 (UTC). Every run is named by the figure it carries.
 * A run that is not done has no merge outcome; a skipped one is done with none.
 */
export async function seedHistory(db: Database): Promise<void> {
  const data = db.app.get(DataSource);
  const runs = data.getRepository(RunEntity);
  const save = (row: RunEntity) => runs.save(row);
  await save(run('task-a', '2026-11-05T01:00:00.000Z', { spentUsd: 2, activeMs: 1000, shellEdits: 3 }));
  await save(run('task-b', '2026-11-05T10:00:00.000Z', { spentUsd: 4, returns: 2, activeMs: 3000 }));
  await save(
    run('task-c', '2026-11-05T12:00:00.000Z', {
      status: 'failed',
      state: 'failed',
      spentUsd: 1,
      activeMs: 500,
      shellEdits: 7,
    }),
  );
  await save(run('task-skip', '2026-11-05T13:00:00.000Z', { spentUsd: 9, mergeOutcome: null }));
  await save(
    run('task-run', '2026-11-05T09:00:00.000Z', { status: 'running', state: 'running', spentUsd: 0.5, activeMs: 200 }),
  );
  await save(
    run('planned', '2026-11-05T14:00:00.000Z', {
      status: 'waiting',
      state: 'waiting',
      stateReason: NOT_STARTED,
      mergeOutcome: null,
    }),
  );
  await save(run('edge-start', '2026-11-05T00:00:00.000Z', { spentUsd: 1, activeMs: 100 }));
  await save(run('edge-end', '2026-11-06T00:00:00.000Z', { spentUsd: 1, activeMs: 100 }));
  await save(run('ist-start', '2026-11-04T18:30:00.000Z', { spentUsd: 1, activeMs: 100 }));
  const epic = await save(
    run('epic-1', '2026-11-05T02:00:00.000Z', {
      spentUsd: 1,
      returns: 1,
      subtasksUsd: 5.5,
      subtasksReturns: 1,
      subtasksActiveMs: 3000,
      subtasksShellEdits: 4,
      doneAt: '2026-11-05T05:00:00.000Z',
      title: 'Epic title',
      prompt: 'Epic prompt',
    }),
  );
  await save(
    run('part-1', '2026-11-05T02:30:00.000Z', { parentRunId: epic.id, spentUsd: 2, returns: 1, activeMs: 2000 }),
  );
  await save(run('part-2', '2026-11-05T03:00:00.000Z', { parentRunId: epic.id, spentUsd: 3, activeMs: 1000 }));
  await save(run('part-skip', '2026-11-05T04:00:00.000Z', { parentRunId: epic.id, spentUsd: 0.5, mergeOutcome: null }));
  const planned = await runs.findOneByOrFail({ key: 'planned' });
  await save(run('planned-part', '2026-11-05T14:30:00.000Z', { parentRunId: planned.id, spentUsd: 3 }));
  await data.transaction(async (manager) => {
    await addToQuarter(manager, '2026-11-05T01:10:00.000Z', NO_SPLIT, { usd: 2.5 });
    await addToQuarter(manager, '2026-11-05T20:00:00.000Z', NO_SPLIT, { usd: 1.5 });
    await addToQuarter(manager, '2026-11-04T23:00:00.000Z', NO_SPLIT, { usd: 4 });
  });
  const stalls = data.getRepository(ServerStallEntity);
  const kind: ServerStallKind = 'server-blocked';
  const stall = {
    durationMs: 1000,
    kind,
    runningAgents: 0,
    runningChecks: 0,
    runningSetups: 0,
    cpuPercent: 0,
    memoryBytes: 0,
  };
  await stalls.save({ ...stall, startedAt: '2026-11-05T06:00:00.000Z' });
  await stalls.save({ ...stall, startedAt: '2026-11-04T19:00:00.000Z' });
}
