import { DataSource } from 'typeorm';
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
const STARTED = '2026-12-20T20:00:00.000Z';

/** The runs of backlog 1: each run of a backlog has a task of its own. */
const OWN = (taskId: string) => ({ backlogId: 1, taskId });

describe('ChecksReportInputs', () => {
  it('lists only the done runs of the backlog and its parts that have check or CI rows of the repository, newest first', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const checked = await seedDoneRun(db.app, 'checked', FIRST, OWN('one'));
      const ciOnly = await seedDoneRun(db.app, 'ci-only', SECOND, OWN('two'));
      const working = await seedDoneRun(db.app, 'working', THIRD, { ...OWN('three'), state: 'working', doneAt: null });
      const other = await seedDoneRun(db.app, 'other', THIRD, OWN('four'));
      const part = await seedDoneRun(db.app, 'part', THIRD, { parentRunId: checked.id, taskId: 'part-1' });
      const elsewhere = await seedDoneRun(db.app, 'elsewhere', THIRD, { backlogId: 2, taskId: 'one' });
      const standalone = await seedDoneRun(db.app, 'standalone', THIRD);
      await seedDoneRun(db.app, 'bare', THIRD, OWN('five'));
      await seedCheck(db.app, checked, 'a1', {});
      await seedJob(db.app, ciOnly, {});
      await seedCheck(db.app, working, 'a2', {});
      await seedCheck(db.app, other, 'a3', { repo: 'api' });
      await seedCheck(db.app, part, 'a4', {});
      await seedCheck(db.app, elsewhere, 'a5', {});
      await seedCheck(db.app, standalone, 'a6', {});
      const found = await inputs.finishedRuns(1, 'web');
      expect(found.map((run) => run.key)).toEqual(['part', 'ci-only', 'checked']);
      expect(found[1]).toEqual({ id: ciOnly.id, key: 'ci-only', doneAt: SECOND, checksMs: 0, ciMs: 0 });
      expect((await inputs.finishedRuns(2, 'web')).map((run) => run.key)).toEqual(['elsewhere']);
    } finally {
      await db.close();
    }
  });

  it('reads the newest 100 finished runs of the pair and no more, however many it has', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      await data.query(
        `INSERT INTO runs (key, status, state, done_at, current_step, runtime, code_host, created_at, updated_at, backlog_id)
           SELECT 'bulk-' || lpad(n::text, 4, '0'), 'done', 'done', $1::text || lpad(n::text, 4, '0'), 'pipeline', 'claude', '', $1::text, $1::text, 1
           FROM generate_series(1, 130) n`,
        ['2026-12-20T10:'],
      );
      await data.query(
        `INSERT INTO check_commands (run_id, attempt_id, repo, command, name, command_index, status, skipped, exit_code, cores, browser_cores)
           SELECT id, key, 'web', 'npm test', 'test', 0, 'passed', 0, 0, 4, 0 FROM runs WHERE key LIKE 'bulk-%'`,
      );

      const found = await db.app.get(ChecksReportInputs).finishedRuns(1, 'web');

      expect(found).toHaveLength(100);
      expect(found[0].key).toBe('bulk-0130');
      expect(found[99].key).toBe('bulk-0031');
    } finally {
      await db.close();
    }
  });

  it('gives no run for a repository none of the backlog runs have rows of, whatever another backlog does with it', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const reads = await seedDoneRun(db.app, 'reads-only', FIRST, OWN('one'));
      await seedCheck(db.app, reads, 'a1', { repo: 'api' });
      const writes = await seedDoneRun(db.app, 'writes', SECOND, { backlogId: 2, taskId: 'one' });
      await seedCheck(db.app, writes, 'a3', { repo: 'docs' });

      expect(await inputs.finishedRuns(1, 'docs')).toEqual([]);
      expect((await inputs.finishedRuns(1, 'api')).map((run) => run.key)).toEqual(['reads-only']);
      expect((await inputs.finishedRuns(2, 'docs')).map((run) => run.key)).toEqual(['writes']);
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

  it('gives the task, the start and the end of the newest merged tuning run of the repository, not a skipped one', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const tuning = { backlogId: 1, tunesChecks: 'web' };
      await seedDoneRun(db.app, 'tune-old', FIRST, { ...tuning, taskId: 'tune-old', mergeOutcome: MERGED_OUTCOME });
      await seedDoneRun(db.app, 'tune', SECOND, {
        ...tuning,
        taskId: 'tune-web',
        mergeOutcome: MERGED_OUTCOME,
        createdAt: STARTED,
      });
      await seedDoneRun(db.app, 'tune-skipped', THIRD, { ...tuning, taskId: 'tune-skipped' });
      await seedDoneRun(db.app, 'tune-api', THIRD, {
        backlogId: 1,
        taskId: 'tune-api',
        tunesChecks: 'api',
        mergeOutcome: MERGED_OUTCOME,
      });
      await seedDoneRun(db.app, 'tune-other', THIRD, {
        backlogId: 2,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });
      expect(await inputs.lastTuningMerge(1, 'web')).toEqual({
        taskId: 'tune-web',
        startedAt: STARTED,
        doneAt: SECOND,
      });
      expect(await inputs.lastTuningMerge(1, 'docs')).toBeNull();
      expect(await inputs.lastTuningMerge(3, 'web')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('gives the passes after a failure of the repository recorded after a time, outside any window of runs', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const early = await seedFlaky(db.app, 'run-1', 'web', 'early', { createdAt: FIRST });
      const late = await seedFlaky(db.app, 'run-2', 'web', 'late', { createdAt: THIRD });
      const again = await seedFlaky(db.app, 'run-3', 'web', 'late', { createdAt: THIRD });
      await seedFlaky(db.app, 'run-4', 'api', 'late', { createdAt: THIRD });
      const edge = await seedFlaky(db.app, 'run-5', 'web', 'edge', { createdAt: SECOND });
      expect(await inputs.flakySince('web', SECOND)).toEqual([
        { id: late.id, runKey: 'run-2', test: 'late', createdAt: THIRD },
        { id: again.id, runKey: 'run-3', test: 'late', createdAt: THIRD },
      ]);
      expect((await inputs.flakySince('web', null)).map((row) => row.id)).toEqual([
        early.id,
        late.id,
        again.id,
        edge.id,
      ]);
      expect(await inputs.flakySince('docs', null)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('gives the pending runs with the pairs they are finished runs of, and a run of no pair once', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      const web = await seedDoneRun(db.app, 'web-run', SECOND, OWN('one'));
      const both = await seedDoneRun(db.app, 'both-run', THIRD, OWN('two'));
      const elsewhere = await seedDoneRun(db.app, 'elsewhere', FIRST, { backlogId: 2, taskId: 'one' });
      const part = await seedDoneRun(db.app, 'part', FIRST, { parentRunId: web.id, taskId: 'part-1' });
      await seedDoneRun(db.app, 'bare', FIRST, OWN('three'));
      const working = await seedDoneRun(db.app, 'working', FIRST, { ...OWN('four'), state: 'working', doneAt: null });
      await seedCheck(db.app, web, 'a1', {});
      await seedCheck(db.app, both, 'a2', {});
      await seedCheck(db.app, both, 'a2', { repo: 'api', commandIndex: 1 });
      await seedCheck(db.app, elsewhere, 'a3', {});
      await seedCheck(db.app, part, 'a4', {});
      await seedCheck(db.app, working, 'a5', {});
      const pairs = [
        { backlogId: 1, repository: 'web' },
        { backlogId: 1, repository: 'api' },
        { backlogId: 1, repository: 'docs' },
      ];

      const found = await inputs.newlyFinished(pairs);

      expect(found.map((row) => [row.runKey, row.backlogId, row.repository, row.doneAt])).toEqual([
        ['web-run', 1, 'web', SECOND],
        ['both-run', 1, 'web', THIRD],
        ['both-run', 1, 'api', THIRD],
        ['elsewhere', null, null, FIRST],
        ['part', 1, 'web', FIRST],
        ['bare', null, null, FIRST],
      ]);
      expect(found.map((row) => row.runId)).toEqual(
        [web.id, both.id, both.id, elsewhere.id, part.id, found[5]?.runId].map(Number),
      );
    } finally {
      await db.close();
    }
  });

  it('gives each pending run once with no pair when there is no pair, and nothing when none is pending', async () => {
    const db = await repositoryDatabase();
    try {
      const inputs = db.app.get(ChecksReportInputs);
      expect(await inputs.newlyFinished([])).toEqual([]);
      const run = await seedDoneRun(db.app, 'run', FIRST, OWN('one'));
      await seedCheck(db.app, run, 'a1', {});
      expect((await inputs.newlyFinished([])).map((row) => [row.runKey, row.backlogId])).toEqual([['run', null]]);
      await db.app.get(ChecksBaselineRepository).dropPending([run.id]);
      expect(await inputs.newlyFinished([{ backlogId: 1, repository: 'web' }])).toEqual([]);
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
