import { DataSource } from 'typeorm';
import type { ChecksReportEntity } from '../../../history/checks-figures/checks-report.entity';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import {
  seedCheck,
  seedDoneRun,
  seedFlaky,
  seedJob,
  seedReturn,
  seedSample,
  seedVisit,
} from '../../../history/checks-figures/report-inputs.spec-helpers';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { ChecksReportBuilder } from './report-builder';
import { reportText } from './report-text';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

/** A done run of 'web' with its browser check, its three visits, a return, a pass after a failure and a CI job. */
async function seedWebRun(db: Database, key: string, doneAt: string) {
  const run = await seedDoneRun(db.app, key, doneAt, { backlogId: 1, taskId: key });
  await seedCheck(db.app, run, `${key}-attempt`, { name: 'browser', command: 'npm run browser', browserCores: 2 });
  const samples = [seedSample('0', 100), seedSample('renderer:0', 200)];
  await seedVisit(db.app, run, 'checks', 600_000, `${key}-attempt`, samples);
  await seedVisit(db.app, run, 'implement', 1_200_000);
  await seedVisit(db.app, run, 'pipeline', 900_000);
  await seedReturn(db.app, run, 'checks', { commands: ['npm run browser'] });
  await seedFlaky(db.app, key, 'web', 'browser');
  await seedJob(db.app, run, {});
  return run;
}

/** What the pass holds when it asks for a report: the finished runs of the backlog, and the report before and the task between, if any. */
async function heldOf(
  db: Database,
  before: ChecksReportEntity | null = null,
  tuningBetween: string | null = null,
  flakySince: string | null = null,
) {
  return { runs: await db.app.get(ChecksReportInputs).finishedRuns(1, 'web'), before, tuningBetween, flakySince };
}

function builderOf(db: Database): ChecksReportBuilder {
  return new ChecksReportBuilder(db.app.get(ChecksReportInputs), db.app.get(ChecksReportRepository), db.clock);
}

async function storedReports(db: Database): Promise<number> {
  const [found] = await db.app
    .get(DataSource)
    .query<{ total: string }[]>('SELECT COUNT(*) AS total FROM checks_reports');
  return Number(found.total);
}

describe('ChecksReportBuilder', () => {
  it('computes the report of the stored runs and stores it with the key of its event', async () => {
    const db = await repositoryDatabase();
    try {
      await seedWebRun(db, 'run-1', '2026-12-20T10:00:00.000Z');
      await seedWebRun(db, 'run-2', '2026-12-21T10:00:00.000Z');
      const report = await builderOf(db).build(1, 'web', 'checks-report:web:milestone:1', await heldOf(db));
      expect(report).toMatchObject({
        repository: 'web',
        runs: 2,
        checksMedianMs: 600_000,
        ciMedianMs: 900_000,
        previous: null,
        tuningBetween: null,
      });
      expect(report.checks).toMatchObject([
        { name: 'browser', runs: 2, coresHeld: 4, coresUsed: 1, browserCoresHeld: 2, browserCoresUsed: 2, returns: 2 },
      ]);
      expect(report.jobs).toMatchObject([{ name: 'test', setUpMs: 120_000, ownMs: 480_000, endsLastRuns: 2 }]);
      expect(await storedReports(db)).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('gives the stored report for the same key, even after another run is done', async () => {
    const db = await repositoryDatabase();
    try {
      await seedWebRun(db, 'run-1', '2026-12-20T10:00:00.000Z');
      const builder = builderOf(db);
      const first = await builder.build(1, 'web', 'checks-report:web:milestone:1', await heldOf(db));
      await seedWebRun(db, 'run-2', '2026-12-21T10:00:00.000Z');
      db.clock.advance(60_000);
      expect(await builder.build(1, 'web', 'checks-report:web:milestone:1', await heldOf(db))).toEqual(first);
      expect(first.runs).toBe(1);
      expect(await storedReports(db)).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('gives a report after the first the figures before it and the tuning task it is told was merged between the two', async () => {
    const db = await repositoryDatabase();
    try {
      await seedWebRun(db, 'run-1', '2026-12-20T10:00:00.000Z');
      const builder = builderOf(db);
      const first = await builder.build(1, 'web', 'checks-report:web:runs:run-1', await heldOf(db));
      await seedWebRun(db, 'run-2', '2026-12-21T10:00:00.000Z');
      db.clock.advance(60_000);
      const before = await db.app.get(ChecksReportRepository).latestBefore(1, 'web', db.clock.iso());
      const second = await builder.build(
        1,
        'web',
        'checks-report:web:runs:run-2',
        await heldOf(db, before, 'tune-web'),
      );
      expect(second.runs).toBe(2);
      expect(second.tuningBetween).toBe('tune-web');
      expect(second.previous).toEqual({ ...first, previous: undefined, tuningBetween: undefined, flaky: undefined });
      expect(await storedReports(db)).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('lists a flaky test recorded outside the finished runs of the report, and none recorded before the tuning task started', async () => {
    const db = await repositoryDatabase();
    try {
      await seedWebRun(db, 'run-1', '2026-12-20T10:00:00.000Z');
      await seedFlaky(db.app, 'elsewhere', 'web', 'e2e', { createdAt: '2026-12-25T10:00:00.000Z' });
      await seedFlaky(db.app, 'elsewhere', 'api', 'other-repository', { createdAt: '2026-12-25T10:00:00.000Z' });
      const builder = builderOf(db);
      const all = await builder.build(1, 'web', 'checks-report:web:runs:all', await heldOf(db));
      expect(all.flaky?.map((line) => [line.test, line.runs])).toEqual([
        ['browser', ['run-1']],
        ['e2e', ['elsewhere']],
      ]);
      const since = await heldOf(db, null, null, '2026-12-22T10:00:00.000Z');
      const after = await builder.build(1, 'web', 'checks-report:web:runs:after', since);
      expect(after.flaky?.map((line) => line.test)).toEqual(['e2e']);
      expect(reportText(after)).toContain('e2e: recorded once, in the runs elsewhere');
    } finally {
      await db.close();
    }
  });

  it('computes a report over 7 finished runs and says it covers 7', async () => {
    const db = await repositoryDatabase();
    try {
      for (let day = 1; day <= 7; day++) {
        await seedWebRun(db, `run-${day}`, `2026-12-0${day}T10:00:00.000Z`);
      }
      const report = await builderOf(db).build(1, 'web', 'checks-report:web:runs:run-7', await heldOf(db));
      expect(report.runs).toBe(7);
      expect(reportText(report).split('\n')[0]).toContain('over the last 7 finished runs');
    } finally {
      await db.close();
    }
  });
});
