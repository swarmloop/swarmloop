import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import {
  insertRun,
  insertKilledVisit,
  insertVisit,
  migrate,
  migrateVerdicts,
  migrateWaited,
  seedVerdicts,
  seedRuledOut,
  seedReturns,
  seedReviewerDocs,
  seedPassed,
  allRows,
  withoutStatus,
} from './step-statuses.spec-helpers';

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

/** A visit that ended with a kill reason, as a host outage or a provider limit leaves it. */
describe('WaitedReviewers1803900000000', () => {
  it('adds a waiting row for a reviewer whose newest visit waited with no unfinished row, and changes no other row', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const run = await insertRun(data, 'waited-reviewers', 'running', 'code-review');
      await insertKilledVisit(data, run, 'code-review-code', 'HOST_UNAVAILABLE');
      await insertVisit(data, run, 'code-review-behavior', 'done', 2);
      await insertKilledVisit(data, run, 'code-review-quality', 'RUNTIME_LIMIT');
      await data.query(
        `INSERT INTO step_stats (run_id, step, status) VALUES ($1, 'code-review-quality', 'preparing')`,
        [run],
      );
      const before = await allRows(data);
      await migrateWaited(data);
      const once = await allRows(data);
      expect(await openStatus(data, run, 'code-review-code')).toBe('waiting');
      expect(await openStatus(data, run, 'code-review-behavior')).toBeNull();
      expect(await openStatus(data, run, 'code-review-quality')).toBe('preparing');
      expect(once.filter((row) => row.finished_at !== null)).toEqual(before.filter((row) => row.finished_at !== null));
      await migrateWaited(data);
      expect(await allRows(data)).toEqual(once);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('adds a waiting row for an interrupted reviewer visit whatever its kill reason, since the board reads each as waiting', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const run = await insertRun(data, 'waited-process-died', 'running', 'code-review');
      await insertKilledVisit(data, run, 'code-review-code', 'process died');
      await migrateWaited(data);
      expect(await openStatus(data, run, 'code-review-code')).toBe('waiting');
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});

describe('ReviewWithoutVerdict1804000000000', () => {
  it('reads skipped for a run past code review with no verdict, and keeps done with a verdict and again', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const runs = await seedVerdicts(data);
      await migrateVerdicts(data);
      const word = (run: number) => openStatus(data, run, 'code-review');
      expect(await word(runs.passed)).toBe('skipped');
      expect(await word(runs.noRow)).toBe('skipped');
      expect(await word(runs.finishedOnly)).toBe('skipped');
      expect(await word(runs.done)).toBe('skipped');
      expect(await word(runs.again)).toBe('again');
      expect(await word(runs.withReport)).toBe('done');
      expect(await word(runs.withDecision)).toBe('done');
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('leaves no done for code review on a run that stands before it with no verdict', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const runs = await seedVerdicts(data);
      await migrateVerdicts(data);
      expect(await openStatus(data, runs.before, 'code-review')).toBeNull();
      expect(await openStatus(data, runs.beforeWaiting, 'code-review')).toBe('waiting');
      expect(await openStatus(data, runs.beforeReport, 'code-review')).toBe('done');
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('run twice gives the same rows and changes no finished row', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await seedVerdicts(data);
      const finished = async () => data.query(`SELECT * FROM step_stats WHERE finished_at IS NOT NULL ORDER BY id`);
      const visits = await finished();
      await migrateVerdicts(data);
      const once = await allRows(data);
      await migrateVerdicts(data);
      expect(await allRows(data)).toEqual(once);
      expect(await finished()).toEqual(visits);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
