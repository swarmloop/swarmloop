import { BacklogRepository } from '../backlog/backlog.repository';
import { task } from '../backlog/backlog.repository.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { ChecksBaselineRepository } from './checks-baseline.repository';
import { ChecksReportInputs } from './report-inputs';
import {
  MERGED_OUTCOME,
  seedCheck,
  seedDoneRun,
  seedFlaky,
  seedJob,
  seedReturn,
  seedSample,
  seedVisit,
} from './report-inputs.spec-helpers';

const FIRST = '2026-12-20T10:00:00.000Z';
const SECOND = '2026-12-21T10:00:00.000Z';
const THIRD = '2026-12-22T10:00:00.000Z';

describe('ChecksReportInputs', () => {
  it('lists only the done runs that have check or CI rows of the repository, newest first, cut by limit and after', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const checked = await seedDoneRun(db.app, 'checked', FIRST);
      const ciOnly = await seedDoneRun(db.app, 'ci-only', SECOND);
      const working = await seedDoneRun(db.app, 'working', THIRD, { state: 'working', doneAt: null });
      const other = await seedDoneRun(db.app, 'other', THIRD);
      await seedDoneRun(db.app, 'bare', THIRD);
      await seedCheck(db.app, checked, 'a1', {});
      await seedJob(db.app, ciOnly, {});
      await seedCheck(db.app, working, 'a2', {});
      await seedCheck(db.app, other, 'a3', { repo: 'api' });
      const found = await inputs.finishedRuns('web', 10);
      expect(found.map((run) => run.key)).toEqual(['ci-only', 'checked']);
      expect(found[0]).toEqual({ id: ciOnly.id, key: 'ci-only', doneAt: SECOND, checksMs: 0, ciMs: 0 });
      expect((await inputs.finishedRuns('web', 1)).map((run) => run.key)).toEqual(['ci-only']);
      expect((await inputs.finishedRuns('web', 10, FIRST)).map((run) => run.key)).toEqual(['ci-only']);
    } finally {
      await db.close();
    }
  });

  it('gives no run for a repository the backlog only reads', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const run = await seedDoneRun(db.app, 'reads-only', FIRST);
      await seedCheck(db.app, run, 'a1', { repo: 'api' });
      expect(await inputs.finishedRuns('docs', 20)).toEqual([]);
      expect(await inputs.rowsOf([], 'docs')).toEqual({
        checks: [],
        samples: [],
        visits: [],
        loops: [],
        flaky: [],
        jobs: [],
      });
    } finally {
      await db.close();
    }
  });

  it('reads one row of each kind of a run, and none of another repository, run or status', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const run = await seedDoneRun(db.app, 'run-1', FIRST);
      const unlisted = await seedDoneRun(db.app, 'run-2', SECOND);
      await seedCheck(db.app, run, 'a1', { browserCores: 2 });
      await seedCheck(db.app, run, 'a1', { repo: 'api', commandIndex: 1 });
      await seedCheck(db.app, run, 'a1', { status: 'skipped', commandIndex: 2 });
      await seedCheck(db.app, unlisted, 'a9', {});
      await seedVisit(db.app, run, 'checks', 3000, 'a1', [seedSample('0', 100), seedSample('renderer:0', 200)]);
      await seedVisit(db.app, run, 'implement', 5000);
      await seedVisit(db.app, run, 'pipeline', 7000);
      await seedVisit(db.app, run, 'code-review', 9000);
      await seedVisit(db.app, unlisted, 'checks', 1000, 'a9');
      await seedReturn(db.app, run, 'checks', { commands: ['npm test'] });
      await seedReturn(db.app, run, 'pipeline', { ciOnly: false, jobs: ['test'] });
      await seedReturn(db.app, run, 'review', { reviewers: ['quality'] });
      await seedReturn(db.app, unlisted, 'checks', { commands: ['npm test'] });
      await seedFlaky(db.app, 'run-1', 'web', 'test');
      await seedFlaky(db.app, 'run-2', 'web', 'test');
      await seedJob(db.app, run, {});
      await seedJob(db.app, run, { repository: 'api', jobId: 2 });
      await seedJob(db.app, unlisted, { jobId: 3, steps: null });

      const rows = await inputs.rowsOf([{ id: run.id, key: run.key }], 'web');
      expect(rows.checks).toEqual([
        {
          runId: run.id,
          attemptId: 'a1',
          command: 'npm test',
          name: 'test',
          commandIndex: 0,
          queuedAt: '2026-12-20T10:00:00.000Z',
          startedAt: '2026-12-20T10:00:30.000Z',
          endedAt: '2026-12-20T10:01:30.000Z',
          cores: 4,
          browserCores: 2,
        },
      ]);
      expect([...rows.samples].sort((a, b) => a.source.localeCompare(b.source))).toEqual([
        { attemptId: 'a1', source: '0', cpuPercent: 100 },
        { attemptId: 'a1', source: 'renderer:0', cpuPercent: 200 },
      ]);
      expect(rows.visits.map((visit) => [visit.step, visit.durationMs]).sort()).toEqual([
        ['checks', 3000],
        ['implement', 5000],
        ['pipeline', 7000],
      ]);
      expect(rows.loops.map((loop) => ({ ...loop })).sort((a, b) => a.counter.localeCompare(b.counter))).toEqual([
        { runId: run.id, counter: 'checks', commands: ['npm test'], jobs: [] },
        { runId: run.id, counter: 'pipeline', commands: [], jobs: ['test'] },
      ]);
      expect(rows.flaky).toEqual([{ runKey: 'run-1', project: 'web', test: 'test' }]);
      expect(rows.jobs).toEqual([
        {
          runId: run.id,
          project: 'org/web',
          jobId: 1,
          name: 'test',
          result: 'success',
          durationMs: 600_000,
          queuedMs: 60_000,
          startedAt: '2026-12-20T10:10:00.000Z',
          endedAt: '2026-12-20T10:20:00.000Z',
          steps: [
            { name: 'Install', ms: 120_000, setUp: true, result: 'success' },
            { name: 'Run tests', ms: 480_000, setUp: false, result: 'success' },
          ],
        },
      ]);
    } finally {
      await db.close();
    }
  });

  it('gives the task of the merged tuning run of the repository in the window, not a skipped one, and none outside it', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const tuning = { backlogId: 1, tunesChecks: 'web' };
      await seedDoneRun(db.app, 'tune', SECOND, { ...tuning, taskId: 'tune-web', mergeOutcome: MERGED_OUTCOME });
      await seedDoneRun(db.app, 'tune-skipped', THIRD, { ...tuning, taskId: 'tune-skipped' });
      await seedDoneRun(db.app, 'tune-api', SECOND, {
        backlogId: 1,
        taskId: 'tune-api',
        tunesChecks: 'api',
        mergeOutcome: MERGED_OUTCOME,
      });
      await seedDoneRun(db.app, 'tune-other', SECOND, {
        backlogId: 2,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });
      expect(await inputs.tuningMergedBetween(1, 'web', FIRST, THIRD)).toBe('tune-web');
      expect(await inputs.tuningMergedBetween(1, 'web', SECOND, THIRD)).toBeNull();
      expect(await inputs.tuningMergedBetween(1, 'web', FIRST, FIRST)).toBeNull();
      expect(await inputs.tuningMergedBetween(1, 'docs', FIRST, THIRD)).toBeNull();
      expect(await inputs.tuningMergedBetween(3, 'web', FIRST, THIRD)).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('gives the pairs whose newest finished run is not the one their baseline took in, each backlog by its own baseline', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const baselines = db.app.get(ChecksBaselineRepository);
      const older = await seedDoneRun(db.app, 'older', FIRST);
      const newest = await seedDoneRun(db.app, 'newest', SECOND);
      const apiRun = await seedDoneRun(db.app, 'api-run', THIRD);
      await seedCheck(db.app, older, 'a1', {});
      await seedCheck(db.app, newest, 'a2', {});
      await seedCheck(db.app, apiRun, 'a3', { repo: 'api' });
      const baseline = (backlogId: number, repository: string, lastRunKey: string) =>
        baselines.save({
          backlogId,
          repository,
          lowestMs: null,
          sinceTask: null,
          lastRunKey,
          slowerKey: null,
          updatedAt: FIRST,
        });
      await baseline(1, 'web', 'older');
      await baseline(2, 'web', 'newest');
      await baseline(1, 'api', 'api-run');

      const found = await inputs.newlyFinished([
        { backlogId: 1, repository: 'web' },
        { backlogId: 2, repository: 'web' },
        { backlogId: 3, repository: 'web' },
        { backlogId: 1, repository: 'api' },
        { backlogId: 1, repository: 'docs' },
      ]);

      expect(found).toEqual([
        { backlogId: 1, repository: 'web', runKey: 'newest' },
        { backlogId: 3, repository: 'web', runKey: 'newest' },
      ]);
      expect(await inputs.newlyFinished([])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('says a task that tunes the repository is open until it is merged or skipped', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const backlogs = db.app.get(BacklogRepository);
      const saved = await backlogs.saveBacklog({
        name: 'alpha',
        owner: 'ada',
        repositories: ['web'],
        mergeMode: 'green',
        paused: false,
        createdAt: FIRST,
      });
      const id = saved.id as number;
      expect(await inputs.tuningOpen(id, 'web')).toBe(false);

      const tuning = (slug: string, tunesChecks: string, status: 'waiting' | 'merged' | 'skipped') =>
        backlogs.saveTask(task(id, slug, { fixesMain: null, tunesChecks, status, depends: [] }));
      await tuning('tune-api', 'api', 'waiting');
      expect(await inputs.tuningOpen(id, 'web')).toBe(false);
      await tuning('tune-web', 'web', 'waiting');
      expect(await inputs.tuningOpen(id, 'web')).toBe(true);
      expect(await inputs.tuningOpen(id + 1, 'web')).toBe(false);

      await tuning('tune-web', 'web', 'skipped');
      expect(await inputs.tuningOpen(id, 'web')).toBe(false);
      await tuning('tune-web', 'web', 'merged');
      expect(await inputs.tuningOpen(id, 'web')).toBe(false);
    } finally {
      await db.close();
    }
  });
});
