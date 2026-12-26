import { checksOf, ciJobsOf } from '../../api/stats/checks/periods';
import { BacklogRepository } from '../backlog/backlog.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { ChecksPeriodReads } from './period-reads';
import { MERGED_OUTCOME, seedCheck, seedDoneRun, seedJob } from './report-inputs.spec-helpers';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const SINCE = ago(7 * DAY);

async function backlogs(db: Awaited<ReturnType<typeof repositoryDatabase>>): Promise<[number, number]> {
  const repository = db.app.get(BacklogRepository);
  const save = (name: string) =>
    repository.saveBacklog({
      name,
      owner: 'ann',
      repositories: ['web'],
      mergeMode: 'ok',
      paused: false,
      createdAt: ago(30 * DAY),
    });
  return [(await save('shop')).id as number, (await save('blog')).id as number];
}

describe('ChecksPeriodReads', () => {
  it("reads only the chosen backlog's runs of the week, with their checks and jobs, and each tuning with its windows", async () => {
    const db = await repositoryDatabase();
    try {
      const [shop, blog] = await backlogs(db);
      const tuned = { tunesChecks: 'web', taskStatus: 'merged', mergeOutcome: MERGED_OUTCOME };
      const lately = await seedDoneRun(db.app, 'lately', ago(2 * HOUR), {
        backlogId: shop,
        taskId: 'one',
        checksMs: 60_000,
        ciMs: 120_000,
      });
      const part = await seedDoneRun(db.app, 'part', ago(3 * HOUR), { parentRunId: lately.id, taskId: 'one-1' });
      const older = await seedDoneRun(db.app, 'older', ago(10 * DAY), { backlogId: shop, taskId: 'two' });
      const recentTuning = await seedDoneRun(db.app, 'tune-new', ago(2 * DAY), {
        backlogId: shop,
        taskId: 'tune-new',
        ...tuned,
      });
      const afterTuning = await seedDoneRun(db.app, 'after-new', ago(2 * DAY - 3 * HOUR), {
        backlogId: shop,
        taskId: 'three',
      });
      const oldTuning = await seedDoneRun(db.app, 'tune-old', ago(10 * DAY), {
        backlogId: shop,
        taskId: 'tune-old',
        ...tuned,
      });
      const afterOld = await seedDoneRun(db.app, 'after-old', ago(10 * DAY - 5 * HOUR), {
        backlogId: shop,
        taskId: 'four',
      });
      const far = await seedDoneRun(db.app, 'far', ago(5 * DAY), { backlogId: shop, taskId: 'five' });
      const elsewhere = await seedDoneRun(db.app, 'elsewhere', ago(2 * HOUR), { backlogId: blog, taskId: 'one' });
      await seedDoneRun(db.app, 'working', ago(HOUR), {
        backlogId: shop,
        taskId: 'six',
        state: 'working',
        doneAt: null,
      });
      await seedCheck(db.app, lately, 'a1', { name: 'test', commandIndex: 0 });
      await seedCheck(db.app, lately, 'a1', {
        name: 'test',
        command: 'npm run test:web',
        commandIndex: 1,
        status: 'failed',
      });
      await seedCheck(db.app, part, 'a2', { name: 'lint', command: 'npm run lint' });
      await seedCheck(db.app, elsewhere, 'a3', {});
      await seedJob(db.app, lately, { name: 'build' });
      await seedJob(db.app, elsewhere, { name: 'build' });

      const read = await db.app.get(ChecksPeriodReads).read('shop', SINCE);

      const ids = (runs: { id: number }[]) => runs.map(({ id }) => id).sort((a, b) => a - b);
      expect(ids(read.runs)).toEqual(ids([lately, part, recentTuning, afterTuning, far]));
      expect(read.runs.find(({ id }) => id === lately.id)).toEqual({
        id: lately.id,
        doneAt: ago(2 * HOUR),
        checksMs: 60_000,
        ciMs: 120_000,
      });
      expect(read.checks.map(({ runId }) => runId).sort()).toEqual([lately.id, lately.id, part.id].sort());
      expect(read.jobs).toEqual([{ runId: lately.id, name: 'build', durationMs: 600_000 }]);
      // Two commands that share a name are one check.
      const lines = checksOf(read.runs, read.checks, NOW);
      expect(lines.map(({ name }) => name).sort()).toEqual(['lint', 'test']);
      expect(lines.find(({ name }) => name === 'test')?.day.failedPct).toBe(50);
      expect(ciJobsOf(read.runs, read.jobs, NOW).listed.map(({ name }) => name)).toEqual(['build']);

      expect(read.tunings.map(({ key }) => key)).toEqual(['tune-new', 'tune-old']);
      expect(read.olderTunings).toBe(0);
      // The windows of both merges, whatever the week: the runs 24 hours around each, the tuning's own run included,
      // and a run older than the week that finished in the old merge's window.
      expect(read.windowRuns.map(({ doneAt }) => doneAt).sort()).toEqual(
        [recentTuning, afterTuning, oldTuning, afterOld, older].map(({ doneAt }) => doneAt as string).sort(),
      );
    } finally {
      await db.close();
    }
  });

  it('lists the newest 10 merged tunings and counts the older ones', async () => {
    const db = await repositoryDatabase();
    try {
      const [shop] = await backlogs(db);
      for (let n = 1; n <= 12; n++) {
        await seedDoneRun(db.app, `tune-${n}`, ago(n * HOUR), {
          backlogId: shop,
          taskId: `tune-${n}`,
          tunesChecks: 'web',
          taskStatus: 'merged',
          mergeOutcome: MERGED_OUTCOME,
        });
      }
      const read = await db.app.get(ChecksPeriodReads).read('shop', SINCE);
      expect(read.tunings.map(({ key }) => key)).toEqual(Array.from({ length: 10 }, (_, i) => `tune-${i + 1}`));
      expect(read.olderTunings).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('reads nothing for an unknown backlog, and no check, job or window for a backlog with no run or tuning', async () => {
    const db = await repositoryDatabase();
    try {
      await backlogs(db);
      const reads = db.app.get(ChecksPeriodReads);
      const empty = { runs: [], checks: [], jobs: [], tunings: [], olderTunings: 0, windowRuns: [] };
      expect(await reads.read('missing', SINCE)).toEqual(empty);
      expect(await reads.read('blog', SINCE)).toEqual(empty);
    } finally {
      await db.close();
    }
  });
});
