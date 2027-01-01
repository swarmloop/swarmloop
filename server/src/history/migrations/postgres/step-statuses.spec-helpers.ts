import type { DataSource } from 'typeorm';
import { StepStatuses1803800000000 } from './1803800000000-step-statuses';
import { WaitedReviewers1803900000000 } from './1803900000000-waited-reviewers';

/** A time of the run, in minutes past ten: the same format every row is written in, so the times compare as text. */
function at(minute: number): string {
  return `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
}

export async function insertRun(data: DataSource, key: string, status: string, currentStep: string): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state)
     VALUES ($1, $2, $3, 'claude', 'github', $4, $4, 'working') RETURNING id`,
    [key, status, currentStep, at(0)],
  );
  return Number(rows[0].id);
}

/** A finished row: a visit that ended at the given minute with the given word. */
export async function insertVisit(
  data: DataSource,
  run: number,
  step: string,
  status: string,
  minute: number,
): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(
    `INSERT INTO step_stats (run_id, step, attempt, started_at, finished_at, duration_ms, status)
     VALUES ($1, $2, 1, $3, $3, 0, $4) RETURNING id`,
    [run, step, at(minute), status],
  );
  return Number(rows[0].id);
}

async function insertDocument(
  data: DataSource,
  run: number,
  stepStat: number,
  kind: string,
  body: string,
): Promise<void> {
  await data.query(
    `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
     VALUES ($1, $2, $3, 1, $4, '', $5)`,
    [run, stepStat, kind, body, at(0)],
  );
}

async function insertLoop(
  data: DataSource,
  run: number,
  counter: string,
  reason: string,
  minute: number,
): Promise<void> {
  await data.query(
    `INSERT INTO loop_events (run_id, counter, attempt, reason, created_at) VALUES ($1, $2, 1, $3, $4)`,
    [run, counter, reason, at(minute)],
  );
}

export async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new StepStatuses1803800000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** A run whose reviewer's finding the planner ruled out, with an earlier round of the same reviewer. */
export async function seedRuledOut(data: DataSource): Promise<{ kept: number; ruled: number }> {
  const run = await insertRun(data, 'ruled-out', 'running', 'commit');
  const kept = await insertVisit(data, run, 'code-review-code', 'returned', 1);
  await insertVisit(data, run, 'code-review', 'returned', 2);
  const ruled = await insertVisit(data, run, 'code-review-code', 'returned', 3);
  const review = await insertVisit(data, run, 'code-review', 'returned', 4);
  await insertDocument(
    data,
    run,
    review,
    'review_code',
    '## code\nreason: The planner ruled the finding out: the check is wrong',
  );
  return { kept, ruled };
}

/** Visits that sent work back, and visits that only waited, each told from what is stored. */
export async function seedReturns(data: DataSource): Promise<Record<string, number>> {
  const run = await insertRun(data, 'returns', 'running', 'checks');
  const sentBack = await insertVisit(data, run, 'commit', 'waiting', 1);
  await insertDocument(data, run, sentBack, 'return', 'the commit is missing');
  const infrastructure = await insertVisit(data, run, 'commit', 'waiting', 2);
  await insertDocument(data, run, infrastructure, 'issues', 'the host was down');
  const looped = await insertVisit(data, run, 'checks', 'waiting', 3);
  await insertLoop(data, run, 'checks', 'checks', 2);
  const quiet = await insertVisit(data, run, 'checks', 'waiting', 5);
  const planner = await insertVisit(data, run, 'code-review', 'waiting', 7);
  const behavior = await insertVisit(data, run, 'code-review-behavior', 'waiting', 8);
  await insertDocument(
    data,
    run,
    behavior,
    'review_behavior_result',
    '{"decision":"return","review":"The behavior is wrong.","summary":["one finding"],"sections":{}}',
  );
  const asked = await insertVisit(data, run, 'code-review-requirements', 'waiting', 9);
  await insertDocument(
    data,
    run,
    asked,
    'review_requirements_result',
    '{"decision":"return","review":"The file is not named.","summary":["one question"],"question":"Which file?"}',
  );
  const held = await insertVisit(data, run, 'code-review-code', 'waiting', 10);
  await insertDocument(
    data,
    run,
    held,
    'review_code_result',
    '{"decision":"return","review":"The file is not named.","summary":["one question"],"sections":{},"question":"Which file?"}',
  );
  await insertLoop(data, run, 'review', 'review_code', 11);
  // Old rendered reviews with no result: a decorated final return, and a quoted earlier return under a final ok.
  const decorated = await insertVisit(data, run, 'code-review-quality', 'waiting', 12);
  await insertDocument(
    data,
    run,
    decorated,
    'review_quality',
    '## quality\nnotes\n**decision: return — one broken behavior**\n',
  );
  const quoted = await insertVisit(data, run, 'code-review-performance', 'waiting', 13);
  await insertDocument(data, run, quoted, 'review_performance', 'decision: return\nmore\ndecision: ok\n');
  return { sentBack, infrastructure, looped, quiet, planner, behavior, asked, held, decorated, quoted };
}

/** Reviewers shown from documents only: rendered reviews read as the board reads them, and a retired reviewer's result. */
export async function seedReviewerDocs(data: DataSource): Promise<number> {
  const run = await insertRun(data, 'reviewer-docs', 'done', 'done');
  const review = await insertVisit(data, run, 'code-review', 'done', 1);
  await insertDocument(
    data,
    run,
    review,
    'review_regressions',
    '## regressions\nno findings\n**decision: return — one broken behavior**\n',
  );
  await insertDocument(data, run, review, 'review_quality', 'decision: return\nmore\ndecision: ok\n');
  await insertDocument(data, run, review, 'review_requirements', '`decision: ok`\n');
  await insertDocument(
    data,
    run,
    review,
    'review_security_result',
    '{"decision":"return","review":"The check is missing.","summary":["one finding"]}',
  );
  await insertDocument(data, run, review, 'review_performance', '## performance\nnot written down\n');
  const code = await insertVisit(data, run, 'code-review-code', 'waiting', 2);
  await insertDocument(
    data,
    run,
    code,
    'review_code_result',
    '{"decision":"return","review":"The check is missing.","summary":["one finding"],"sections":{}}',
  );
  return run;
}

/** A finished run whose only decision is a retired reviewer's: it has no report, so the report card reads that decision. */
export async function seedRetiredDecision(data: DataSource): Promise<number> {
  const run = await insertRun(data, 'retired-only', 'done', 'done');
  const review = await insertVisit(data, run, 'code-review', 'done', 1);
  await insertDocument(data, run, review, 'review_quality', '## quality\nno findings\n**decision: ok**\n');
  return run;
}

/** Runs whose steps read as not started: passed steps, a skipped and a returned visit, and a current step of each status. */
export async function seedPassed(data: DataSource): Promise<Record<string, number>> {
  const running = await insertRun(data, 'passed-running', 'running', 'commit');
  await insertVisit(data, running, 'checks', 'waiting', 1);
  await insertVisit(data, running, 'code-review', 'returned', 2);
  await insertVisit(data, running, 'research', 'skipped', 3);
  const done = await insertRun(data, 'passed-done', 'done', 'done');
  const stopped = await insertRun(data, 'passed-stopped', 'stopped', 'checks');
  const waiting = await insertRun(data, 'passed-waiting', 'waiting', 'checks');
  const failed = await insertRun(data, 'passed-failed', 'failed', 'implement');
  return { running, done, stopped, waiting, failed };
}

/** Every stored row, in id order. */
export async function allRows(data: DataSource): Promise<Array<Record<string, unknown>>> {
  return data.query(`SELECT * FROM step_stats ORDER BY id`);
}

export function withoutStatus(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map(({ status: _status, ...rest }) => rest);
}

export async function migrateWaited(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new WaitedReviewers1803900000000().up(runner);
  } finally {
    await runner.release();
  }
}

export async function insertKilledVisit(
  data: DataSource,
  run: number,
  step: string,
  killReason: string,
): Promise<void> {
  await data.query(
    `INSERT INTO step_stats (run_id, step, attempt, started_at, finished_at, duration_ms, status, kill_reason)
     VALUES ($1, $2, 1, $3, $3, 0, 'interrupted', $4)`,
    [run, step, at(1), killReason],
  );
}
