import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { StepStatuses1803800000000 } from './1803800000000-step-statuses';

/** A time of the run, in minutes past ten: the same format every row is written in, so the times compare as text. */
function at(minute: number): string {
  return `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
}

async function insertRun(data: DataSource, key: string, status: string, currentStep: string): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state)
     VALUES ($1, $2, $3, 'claude', 'github', $4, $4, 'working') RETURNING id`,
    [key, status, currentStep, at(0)],
  );
  return Number(rows[0].id);
}

/** A finished row: a visit that ended at the given minute with the given word. */
async function insertVisit(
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

async function statusOf(data: DataSource, id: number): Promise<string> {
  const rows: Array<{ status: string }> = await data.query(`SELECT status FROM step_stats WHERE id = $1`, [id]);
  return rows[0].status;
}

/** The word of a step's unfinished row in a run, or null when it has none. */
async function openStatus(data: DataSource, run: number, step: string): Promise<string | null> {
  const rows: Array<{ status: string }> = await data.query(
    `SELECT status FROM step_stats WHERE run_id = $1 AND step = $2 AND finished_at IS NULL`,
    [run, step],
  );
  return rows[0]?.status ?? null;
}

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new StepStatuses1803800000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** A run whose reviewer's finding the planner ruled out, with an earlier round of the same reviewer. */
async function seedRuledOut(data: DataSource): Promise<{ kept: number; ruled: number }> {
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
async function seedReturns(data: DataSource): Promise<Record<string, number>> {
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
  await insertDocument(data, run, behavior, 'review_behavior_result', '{"decision":"return","sections":{}}');
  const asked = await insertVisit(data, run, 'code-review-requirements', 'waiting', 9);
  await insertDocument(
    data,
    run,
    asked,
    'review_requirements_result',
    '{"decision":"return","question":"Which file?"}',
  );
  const held = await insertVisit(data, run, 'code-review-code', 'waiting', 10);
  await insertDocument(data, run, held, 'review_code_result', '{"decision":"return","question":"Which file?"}');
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
async function seedReviewerDocs(data: DataSource): Promise<number> {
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
  await insertDocument(data, run, review, 'review_security_result', '{"decision":"return"}');
  await insertDocument(data, run, review, 'review_performance', '## performance\nnot written down\n');
  const code = await insertVisit(data, run, 'code-review-code', 'done', 2);
  await insertDocument(data, run, code, 'review_code_result', '{"decision":"return"}');
  return run;
}

/** Runs whose steps read as not started: passed steps, a skipped and a returned visit, and a current step of each status. */
async function seedPassed(data: DataSource): Promise<Record<string, number>> {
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
async function allRows(data: DataSource): Promise<Array<Record<string, unknown>>> {
  return data.query(`SELECT * FROM step_stats ORDER BY id`);
}

function withoutStatus(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map(({ status: _status, ...rest }) => rest);
}

describe('StepStatuses1803800000000', () => {
  it('marks a ruled-out reviewer done, and keeps an earlier round of the same reviewer', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const { kept, ruled } = await seedRuledOut(data);
      await migrate(data);
      expect(await statusOf(data, ruled)).toBe('done');
      expect(await statusOf(data, kept)).toBe('returned');
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('returns a visit that sent work back, and keeps a visit that only waited', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const ids = await seedReturns(data);
      await migrate(data);
      for (const id of ['sentBack', 'looped', 'behavior', 'held', 'decorated']) {
        expect(await statusOf(data, ids[id])).toBe('returned');
      }
      for (const id of ['infrastructure', 'quiet', 'planner', 'asked', 'quoted']) {
        expect(await statusOf(data, ids[id])).toBe('waiting');
      }
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('adds a row for a reviewer shown from documents only, with its decision, and none without one', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const run = await seedReviewerDocs(data);
      await migrate(data);
      expect(await openStatus(data, run, 'code-review-regressions')).toBe('returned');
      expect(await openStatus(data, run, 'code-review-quality')).toBe('done');
      expect(await openStatus(data, run, 'code-review-requirements')).toBe('done');
      expect(await openStatus(data, run, 'code-review-security')).toBe('returned');
      expect(await openStatus(data, run, 'code-review-performance')).toBeNull();
      expect(await openStatus(data, run, 'code-review-code')).toBeNull();
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('adds a done row for a passed step that reads otherwise, and a row for the current step', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const ids = await seedPassed(data);
      await migrate(data);
      expect(await openStatus(data, ids.running, 'checks')).toBe('done');
      expect(await openStatus(data, ids.running, 'implement')).toBe('done');
      expect(await openStatus(data, ids.running, 'research')).toBeNull();
      expect(await openStatus(data, ids.running, 'code-review')).toBeNull();
      expect(await openStatus(data, ids.running, 'commit')).toBe('running');
      expect(await openStatus(data, ids.running, 'merge-request')).toBeNull();
      expect(await openStatus(data, ids.done, 'done')).toBe('done');
      expect(await openStatus(data, ids.done, 'requirements')).toBe('done');
      expect(await openStatus(data, ids.stopped, 'checks')).toBe('stopped');
      expect(await openStatus(data, ids.stopped, 'implement')).toBe('done');
      expect(await openStatus(data, ids.waiting, 'checks')).toBe('waiting');
      expect(await openStatus(data, ids.failed, 'implement')).toBe('failed');
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('changes nothing when it runs again, and no finished row changes but its word', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await seedRuledOut(data);
      await seedReturns(data);
      await seedReviewerDocs(data);
      await seedPassed(data);
      const before = await allRows(data);
      await migrate(data);
      const once = await allRows(data);
      await migrate(data);
      const twice = await allRows(data);
      expect(twice).toEqual(once);
      const beforeIds = before.map((row) => row.id);
      expect(once.map((row) => row.id)).toEqual(expect.arrayContaining(beforeIds));
      const finishedBefore = before.filter((row) => row.finished_at !== null);
      const finishedAfter = once.filter((row) => row.finished_at !== null);
      expect(finishedAfter.length).toBe(finishedBefore.length);
      expect(withoutStatus(finishedAfter)).toEqual(withoutStatus(finishedBefore));
      for (const row of once.filter((item) => item.finished_at === null)) {
        expect(row).toMatchObject({ attempt: null, attempt_id: null, finished_at: null });
      }
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
