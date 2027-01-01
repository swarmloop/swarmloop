import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { StepEventDraft } from '../../contract/steps/step-events';
import type { LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { BacklogRepository } from '../backlog/backlog.repository';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { CiJobRepository } from '../checks-figures/ci-job.repository';
import type { CiJobEntity } from '../checks-figures/ci-job.entity';
import { VisitRepository } from '../visits/visit.repository';
import { repositoryCall, repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { StepEventLog } from '../documents/step-event.log';
import { RunRepository } from './run.repository';
import { RunRemoval } from './run-removal';
import type { RunEntity } from './run.entity';

const NOW = '2026-01-01T00:00:00.000Z';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

const COUNTED = [
  'step_events',
  'step_event_outputs',
  'agent_exchange_texts',
  'agent_exchanges',
  'resource_samples',
  'step_stats',
  'documents',
];

async function counts(data: DataSource): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of COUNTED) {
    const rows: Array<{ n: number }> = await data.query(`SELECT COUNT(*) AS n FROM ${table}`);
    result[table] = rows[0].n;
  }
  return result;
}

function ciJob(runId: number, jobId: number): Omit<CiJobEntity, 'id'> {
  return {
    runId,
    repository: 'web',
    project: 'org/web',
    sha: 'abc',
    pipelineId: 7,
    attempt: null,
    jobId,
    name: 'test',
    result: 'success',
    durationMs: 1000,
    queuedMs: null,
    startedAt: null,
    endedAt: null,
    steps: null,
    createdAt: NOW,
  };
}

/** One run with a finished visit: a call with its text, a sample, a document, and a tool event with its output. */
async function seed(db: Database, key: string): Promise<RunEntity> {
  const runs = db.app.get(RunRepository);
  const run = await runs.openWaiting(key, '/target');
  const callId = await repositoryCall(db.app);
  const visit = repositoryVisit();
  visit.callIds = [callId];
  const stat = await db.app.get(VisitRepository).finishVisit(run, visit);
  await db.app.get(AgentCallRepository).linkVisit([callId], stat.id);
  const event = {
    runId: run.id,
    attemptId: 'a-1',
    step: 'implement',
    occurredAt: '2026-01-01T00:00:00.000Z',
    kind: 'agent.tool',
    tool: 'Bash',
    target: 'ls',
    result: 'ok',
  } as unknown as StepEventDraft;
  await db.app.get(StepEventLog).append([event], [{ index: 0, text: 'full output' }]);
  return run;
}

describe('RunRemoval', () => {
  it('removeDetails drops the heavy rows of one run, records when, and keeps the run, its visit and documents', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const run = await seed(db, 'run-1');
      await seed(db, 'run-2');
      const before = await counts(data);
      expect(before).toMatchObject({
        step_events: 2,
        step_event_outputs: 2,
        agent_exchange_texts: 2,
        resource_samples: 2,
      });
      db.clock.advance(5000);
      const backlogs = db.app.get(BacklogRepository);
      const backlog = await backlogs.saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['web'],
        mergeMode: 'ok',
        paused: true,
        createdAt: NOW,
      });
      await backlogs.saveTask({
        backlogId: backlog.id as number,
        milestoneId: null,
        slug: 'one',
        title: 'One',
        description: 'Do it',
        repositories: ['web'],
        covers: [],
        depends: [],
        files: [],
        proof: [],
        attachments: [],
        manual: false,
        fixesMain: null,
        tunesChecks: null,
        status: 'running',
        runKey: 'run-1',
        note: '',
        runNow: false,
        mergeOk: false,
        merged: {},
        madeBy: 'planner',
        position: 1,
        createdAt: NOW,
      });
      await backlogs.addDecision({ backlogId: backlog.id as number, text: 'Use SQLite', who: 'ada', createdAt: NOW });
      await db.app.get(RunRemoval).removeDetails(run);
      expect(await backlogs.tasks(backlog.id as number)).toMatchObject([{ slug: 'one', runKey: 'run-1' }]);
      expect(await backlogs.decisions(backlog.id as number)).toMatchObject([{ text: 'Use SQLite' }]);
      expect(await counts(data)).toEqual({
        step_events: 1,
        step_event_outputs: 1,
        agent_exchange_texts: 1,
        agent_exchanges: before.agent_exchanges,
        resource_samples: 1,
        step_stats: before.step_stats,
        documents: before.documents,
      });
      const runs = db.app.get(RunRepository);
      expect((await runs.findRun('run-1'))?.filesRemovedAt).toBe(db.clock.iso());
      expect((await runs.findRun('run-2'))?.filesRemovedAt).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('remove deletes the unfinished step rows of the run with its visits', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await seed(db, 'run-open');
      await db.app
        .get(DataSource)
        .query(`INSERT INTO step_stats (run_id, step, status) VALUES ($1, 'implement', 'running')`, [run.id]);
      await db.app.get(RunRemoval).remove(run);
      expect(await counts(db.app.get(DataSource))).toEqual(Object.fromEntries(COUNTED.map((table) => [table, 0])));
    } finally {
      await db.close();
    }
  });

  it('remove takes the run folder by its path, lists nothing in data/ and leaves no row', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await seed(db, 'run-1');
      const folder = join(db.root, 'data', 'runs', 'run-1');
      mkdirSync(join(folder, 'logs'), { recursive: true });
      writeFileSync(join(folder, 'logs', 'a.txt'), 'x');
      const flat = join(db.root, 'data', 'run-1-implement-output.txt');
      writeFileSync(flat, 'x');
      await db.app.get(RunRemoval).remove(run);
      expect(existsSync(folder)).toBe(false);
      expect(existsSync(flat)).toBe(true);
      expect(await counts(db.app.get(DataSource))).toEqual(Object.fromEntries(COUNTED.map((table) => [table, 0])));
      expect(await db.app.get(RunRepository).findRun('run-1')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('remove tells the backlog its run counted in, read before the rows go', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await seed(db, 'run-1');
      const backlog = await db.app.get(BacklogRepository).saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['web'],
        mergeMode: 'ok',
        paused: true,
        createdAt: NOW,
      });
      await db.app.get(DataSource).query('UPDATE runs SET backlog_id = $1 WHERE id = $2', [backlog.id, run.id]);
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      await db.app.get(RunRemoval).remove(run);
      expect(heard).toContainEqual({
        kind: 'removed',
        key: 'run-1',
        scope: [{ milestoneId: null, backlogId: backlog.id }],
      });
    } finally {
      await db.close();
    }
  });

  it('remove deletes the flaky-test records of the run and leaves those of another run', async () => {
    const db = await repositoryDatabase();
    try {
      const removed = await seed(db, 'run-1');
      const kept = await seed(db, 'run-2');
      const data = db.app.get(DataSource);
      for (const run of [removed, kept]) {
        await data.query(
          `INSERT INTO flaky_tests (run_id, project, repository, test, ref, seed, failed_log, passed_log, created_at)
           VALUES ($1, 'org/web', 'web', 'a flaky check', 'main', NULL, 'failed', 'passed', '2026-12-20T10:00:00.000Z')`,
          [run.key],
        );
      }
      await db.app.get(RunRemoval).remove(removed);
      const rows: Array<{ run_id: string }> = await data.query('SELECT run_id FROM flaky_tests');
      expect(rows.map((row) => row.run_id)).toEqual([kept.key]);
    } finally {
      await db.close();
    }
  });

  it('remove deletes the ci_jobs rows of the run and leaves those of another run', async () => {
    const db = await repositoryDatabase();
    try {
      const removed = await seed(db, 'run-1');
      const kept = await seed(db, 'run-2');
      await db.app.get(CiJobRepository).keep([ciJob(removed.id, 1), ciJob(removed.id, 2), ciJob(kept.id, 1)]);
      await db.app.get(RunRemoval).remove(removed);
      const rows: Array<{ run_id: number }> = await db.app.get(DataSource).query('SELECT run_id FROM ci_jobs');
      expect(rows.map((row) => Number(row.run_id))).toEqual([kept.id]);
    } finally {
      await db.close();
    }
  });

  it('remove deletes the pending row of the run and leaves that of another run', async () => {
    const db = await repositoryDatabase();
    try {
      const removed = await seed(db, 'run-1');
      const kept = await seed(db, 'run-2');
      const data = db.app.get(DataSource);
      for (const run of [removed, kept]) {
        await data.query(
          `INSERT INTO checks_pending_runs (run_id, created_at) VALUES ($1, '2026-12-20T10:00:00.000Z')`,
          [run.id],
        );
      }
      await db.app.get(RunRemoval).remove(removed);
      const rows: Array<{ run_id: number }> = await data.query('SELECT run_id FROM checks_pending_runs');
      expect(rows.map((row) => Number(row.run_id))).toEqual([kept.id]);
    } finally {
      await db.close();
    }
  });
});
