import { DataSource } from 'typeorm';
import { repositoryDatabase } from './repository.spec-helpers';
import type { RunEntity, StepStatEntity } from './entities';

export const AT = '2026-01-01T00:00:00.000Z';

export function run(key: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: AT,
    updatedAt: AT,
    stepStartedAt: AT,
    ...extra,
  };
}

/** A finished visit row of a step, as the visit end stores it. */
export function visitRow(runId: number, step: string, status: string): Partial<StepStatEntity> {
  return { runId, step, attempt: 1, startedAt: AT, finishedAt: AT, durationMs: 1, status };
}

export async function database() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  return { db, data };
}

/** The stored rows of a run as step, status and whether each is a visit, oldest first. */
export async function rowsOf(data: DataSource, runId: number) {
  return data.query<{ step: string; status: string; finished: boolean }[]>(
    'SELECT step, status, finished_at IS NOT NULL AS finished FROM step_stats WHERE run_id = $1 ORDER BY id',
    [runId],
  );
}

/** The unfinished rows of a run, each step's word. */
export async function openOf(data: DataSource, runId: number): Promise<Record<string, string>> {
  const rows = (await rowsOf(data, runId)).filter((row) => !row.finished);
  return Object.fromEntries(rows.map((row) => [row.step, row.status]));
}
