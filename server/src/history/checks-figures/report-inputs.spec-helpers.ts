import type { INestApplicationContext } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { DocumentRepository } from '../documents/document.repository';
import { KeptNeedsRepository } from '../stats/kept-needs.repository';
import { EventRepository } from '../documents/event.repository';
import { CheckCommandEntity, RunEntity } from '../entities';
import type { VisitDraft } from '../visits/visit';
import { insertVisit, tablesOf } from '../visits/visit-insert';
import { repositoryVisit } from '../repository.spec-helpers';
import { FlakyTestEntity } from '../stats/flaky-test.entity';
import { CiJobEntity } from './ci-job.entity';

export const REPORT_AT = '2026-12-20T10:00:00.000Z';

/** The merge outcome of a run whose merge request was merged. A done run without one was skipped. */
export const MERGED_OUTCOME = JSON.stringify({ merged: { web: { sha: 'abc', by: null, at: REPORT_AT, url: null } } });

/**
 * Saves a run of the repository folder 'web' that is done at the time, as the merge watch leaves it, and written then.
 * A run with a `done_at` is on the list of runs the checks report pass has not looked at, as the write that sets it puts it.
 */
export async function seedDoneRun(
  app: INestApplicationContext,
  key: string,
  doneAt: string,
  extra: Partial<RunEntity> = {},
) {
  const data = app.get(DataSource);
  const run = await data.getRepository(RunEntity).save({
    key,
    status: 'done',
    state: 'done',
    doneAt,
    currentStep: 'pipeline',
    runtime: 'claude',
    codeHost: '',
    createdAt: REPORT_AT,
    updatedAt: doneAt,
    ...extra,
  } as Partial<RunEntity> as RunEntity);
  if (run.doneAt !== null) {
    await data.query('INSERT INTO checks_pending_runs (run_id, created_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
      run.id,
      run.updatedAt,
    ]);
  }
  return run;
}

/** Writes the run's delivery list: one line `<repository> <state>` for each repository it publishes or reads. */
export function seedDelivery(app: INestApplicationContext, run: RunEntity, lines: string[]) {
  return app.get(DocumentRepository).putDocument(run, 'delivery', `${lines.join('\n')}\n`);
}

/** Stores one visit of the step with its time, its attempt and its samples, through the one writer of visits. */
export function seedVisit(
  app: TestingModule,
  run: RunEntity,
  step: string,
  durationMs: number,
  attemptId: string | null = null,
  samples: VisitDraft['samples'] = [],
) {
  const draft = { ...repositoryVisit(), document: null, step, durationMs, samples };
  return app
    .get(DataSource)
    .transaction((manager) =>
      insertVisit(
        tablesOf(manager),
        app.get(AgentCallRepository),
        app.get(DocumentRepository),
        app.get(KeptNeedsRepository),
        run,
        draft,
        attemptId,
      ),
    );
}

/** A sample of a checks visit: `source` is the command's index or `renderer:<index>`. */
export function seedSample(source: string, cpuPercent: number): VisitDraft['samples'][number] {
  return { sampledAt: REPORT_AT, cpuPercent, rssBytes: 1, source };
}

/** Saves one finished command of a checks attempt: it ran for 60 s after it waited 30 s for a place. */
export function seedCheck(
  app: INestApplicationContext,
  run: RunEntity,
  attemptId: string,
  extra: Partial<CheckCommandEntity>,
) {
  return app
    .get(DataSource)
    .getRepository(CheckCommandEntity)
    .save({
      runId: run.id,
      attemptId,
      repo: 'web',
      command: 'npm test',
      name: 'test',
      commandIndex: 0,
      status: 'passed',
      skipped: 0,
      exitCode: 0,
      queuedAt: '2026-12-20T10:00:00.000Z',
      startedAt: '2026-12-20T10:00:30.000Z',
      endedAt: '2026-12-20T10:01:30.000Z',
      cores: 4,
      browserCores: 0,
      ...extra,
    } as CheckCommandEntity);
}

/** Saves one job of a run's finished CI: 10 minutes, after a minute for a runner, with a set-up step and its own step. */
export function seedJob(app: TestingModule, run: RunEntity, extra: Partial<CiJobEntity>) {
  return app
    .get(DataSource)
    .getRepository(CiJobEntity)
    .save({
      runId: run.id,
      repository: 'web',
      project: 'org/web',
      sha: 'abc',
      pipelineId: 7,
      attempt: null,
      jobId: 1,
      name: 'test',
      result: 'success',
      durationMs: 600_000,
      queuedMs: 60_000,
      startedAt: '2026-12-20T10:10:00.000Z',
      endedAt: '2026-12-20T10:20:00.000Z',
      steps: JSON.stringify([
        { name: 'Install', ms: 120_000, setUp: true, result: 'success' },
        { name: 'Run tests', ms: 480_000, setUp: false, result: 'success' },
      ]),
      createdAt: REPORT_AT,
      ...extra,
    } as CiJobEntity);
}

/** Records one return of the step on the run, as the loop writer does. */
export function seedReturn(app: TestingModule, run: RunEntity, counter: string, detail: object) {
  return app.get(EventRepository).recordLoop(run, counter, 1, 'failed', detail);
}

/** Saves one pass after a failure, kept under the key of the run that recorded it, for the repository of the project. */
export function seedFlaky(
  app: TestingModule,
  runKey: string,
  project: string,
  test: string,
  extra: Partial<FlakyTestEntity> = {},
) {
  return app
    .get(DataSource)
    .getRepository(FlakyTestEntity)
    .save({
      runId: runKey,
      project,
      repository: project,
      test,
      ref: 'main',
      seed: null,
      failedLog: '',
      passedLog: '',
      createdAt: REPORT_AT,
      ...extra,
    });
}
