import type { DataSource } from 'typeorm';
import { OldRunRows1804100000000 } from './1804100000000-old-run-rows';
import { insertRun, insertVisit } from './step-statuses.spec-helpers';

/** A time of the run, in minutes past ten, in the format every row is written in. */
function at(minute: number): string {
  return `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
}

export async function migrateOldRows(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new OldRunRows1804100000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** The word of a step's unfinished row in a run, or null when it has none. */
export async function openWord(data: DataSource, run: number, step: string): Promise<string | null> {
  const rows: Array<{ status: string }> = await data.query(
    `SELECT status FROM step_stats WHERE run_id = $1 AND step = $2 AND finished_at IS NULL`,
    [run, step],
  );
  return rows[0]?.status ?? null;
}

/** A visit of a step with an attempt id, ended at the given minute. */
async function insertAttemptVisit(data: DataSource, run: number, step: string, attempt: string): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(
    `INSERT INTO step_stats (run_id, step, attempt, attempt_id, started_at, finished_at, duration_ms, status)
     VALUES ($1, $2, 1, $3, $4, $4, 0, 'waiting') RETURNING id`,
    [run, step, attempt, at(1)],
  );
  return Number(rows[0].id);
}

async function insertLaunch(data: DataSource, run: number, step: string, attempt: string, seq: number): Promise<void> {
  await data.query(
    `INSERT INTO step_events (run_id, attempt_id, step, seq, kind, payload, occurred_at, recorded_at)
     VALUES ($1, $2, $3, $4, 'agent.launched', '{}', $5, $5)`,
    [run, attempt, step, seq, at(1)],
  );
}

/** A run that stood at code review: which reviewers launched, and which of them stored a decision or a visit. */
export async function seedCutReviewers(data: DataSource): Promise<Record<string, number>> {
  const cut = await insertRun(data, 'cut-reviewers', 'stopped', 'code-review');
  const review = await insertAttemptVisit(data, cut, 'code-review', 'attempt-known');
  await insertLaunch(data, cut, 'code-review-code', 'attempt-known', 1);
  await insertLaunch(data, cut, 'code-review-behavior', 'attempt-unknown', 2);
  await insertLaunch(data, cut, 'code-review-requirements', 'attempt-known', 3);
  await data.query(
    `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
     VALUES ($1, $2, 'review_requirements_result', 1, '{"decision":"ok","review":"fine"}', '', $3)`,
    [cut, review, at(1)],
  );
  const earlier = await insertRun(data, 'cut-with-visit', 'stopped', 'code-review');
  await insertAttemptVisit(data, earlier, 'code-review', 'attempt-earlier');
  await insertLaunch(data, earlier, 'code-review-code', 'attempt-earlier', 1);
  await insertVisit(data, earlier, 'code-review-code', 'done', 2);
  return { cut, earlier };
}

/** A flow row a rebase wrote, at the given minute. */
async function insertRebase(
  data: DataSource,
  run: number,
  phases: string[],
  from: string,
  minute: number,
): Promise<void> {
  await data.query(
    `INSERT INTO flows (run_id, phases, from_step, created_at, cause) VALUES ($1, $2, $3, $4, 'rebase')`,
    [run, JSON.stringify(phases), from, at(minute)],
  );
}

/** Runs rebased with steps still to run: one at checks, one at code review with reviewer visits, one that is done. */
export async function seedRebased(data: DataSource): Promise<Record<string, number>> {
  const checks = await insertRun(data, 'rebased-checks', 'waiting', 'checks');
  await insertVisit(data, checks, 'checks', 'done', 1);
  await insertVisit(data, checks, 'commit', 'done', 2);
  await insertVisit(data, checks, 'merge-request', 'done', 3);
  await insertVisit(data, checks, 'pipeline', 'done', 4);
  await insertRebase(data, checks, ['planning', 'implementation', 'checks', 'ci'], 'checks', 20);
  await insertVisit(data, checks, 'merge-request', 'done', 25);
  const review = await insertRun(data, 'rebased-review', 'waiting', 'implement');
  await insertVisit(data, review, 'implement', 'done', 1);
  await insertVisit(data, review, 'code-review', 'done', 2);
  await insertVisit(data, review, 'code-review-code', 'done', 2);
  await insertVisit(data, review, 'code-review-requirements', 'returned', 2);
  await insertRebase(data, review, ['planning', 'implementation', 'code-review'], 'implement', 20);
  const done = await insertRun(data, 'rebased-done', 'done', 'done');
  await insertVisit(data, done, 'commit', 'done', 2);
  await insertRebase(data, done, ['ci'], 'commit', 20);
  return { checks, review, done };
}

/** A run that moved back to implement and keeps visits of later steps that ended in each word. */
export async function seedAhead(data: DataSource): Promise<number> {
  const run = await insertRun(data, 'ahead', 'running', 'implement');
  await insertVisit(data, run, 'checks', 'failed', 1);
  await insertVisit(data, run, 'commit', 'waiting', 2);
  await insertVisit(data, run, 'pipeline', 'waiting', 3);
  await insertVisit(data, run, 'merge-request', 'done', 4);
  await insertVisit(data, run, 'code-review', 'failed', 5);
  await insertVisit(data, run, 'plan', 'failed', 6);
  return run;
}
