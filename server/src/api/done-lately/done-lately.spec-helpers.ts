import type { TestingModule } from '@nestjs/testing';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { CommandRepository } from '../../history/commands/command.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { MERGE_WATCH_COUNTER } from '../../history/visits/loop-detail';
import { writeRunState } from '../../history/run-state';
import { LiveHub } from '../../live/live.hub';
import { backlogQueriesOn } from '../../pipeline/backlog/queries.spec-helpers';
import { PipelineService } from '../../pipeline/pipeline.service';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { DoneFigures } from './done-figures';
import { DoneLatelyService } from './done-lately.service';
import { EtaSummary } from '../../pipeline/eta-summary';
import { RunListRows } from '../run-queries/run-list/rows';

/** What a seeded finished run holds. `usd` lands as one row of the log under the run's key. */
export interface FinishedRun {
  /** The merge time; the run is a merged one. */
  at: string;
  createdAt?: string;
  updatedAt?: string;
  usd?: number;
  /** The key of the parent run: the run is one of its subtasks. */
  parent?: string;
  /** How many returns of a step the run records before it is done. */
  returns?: number;
  /** The link of the merge request the run opened. */
  mergeRequest?: string;
}

/** Stores a merged run, as the pipeline leaves it, and the rows of the logs that hold its cost and its returns: they come before the run is done, as in a real flow. */
export async function seedFinished(app: TestingModule, key: string, finished: FinishedRun): Promise<void> {
  const runs = app.get(RunRepository);
  const parent = finished.parent === undefined ? null : await runs.findRun(finished.parent);
  const run = parent ? await runs.openSubtask(key, parent.id, key) : await runs.openWaiting(key, '/target');
  if (finished.usd) await seedCall(app.get(AgentCallRepository), { runKey: key, usd: finished.usd });
  if (finished.returns !== undefined) await recordReturns(app, run, finished.returns);
  if (finished.mergeRequest) {
    const body = `project: web\niid: 4\nurl: ${finished.mergeRequest}\ndraft: false\n`;
    await app.get(DocumentRepository).putDocument(run, 'merge_request', body);
  }
  writeRunState(run, {
    status: 'done',
    currentStep: 'commit',
    merge: { merged: { shop: { sha: null, by: null, at: finished.at, url: null } } },
  });
  if (finished.createdAt) run.createdAt = finished.createdAt;
  if (finished.updatedAt) run.updatedAt = finished.updatedAt;
  await storeRun(runs, run);
}

/** Records `returns` returns of a step on a run, and one merge-watch line, which is no return. */
async function recordReturns(app: TestingModule, run: RunEntity, returns: number): Promise<void> {
  const events = app.get(EventRepository);
  for (let attempt = 1; attempt <= returns; attempt++) {
    await events.recordLoop(run, 'review', attempt, 'a finding');
  }
  await events.recordLoop(run, MERGE_WATCH_COUNTER, 1, 'waiting for the merge');
}

let position = 0;

/** An accepted milestone of a backlog whose tasks each hold one of the run keys. */
export async function seedAcceptedMilestone(
  app: TestingModule,
  backlog: string,
  number: number,
  runKeys: string[],
): Promise<void> {
  const backlogs = app.get(BacklogRepository);
  const at = '2026-01-01T00:00:00.000Z';
  const saved =
    (await backlogs.findBacklog(backlog)) ??
    (await backlogs.saveBacklog({
      name: backlog,
      owner: 'ada',
      repositories: ['shop'],
      mergeMode: 'green',
      paused: false,
      createdAt: at,
    }));
  const milestone = await backlogs.saveMilestone({
    backlogId: saved.id as number,
    number,
    title: 'Checkout',
    goal: '',
    status: 'accepted',
    createdAt: at,
  });
  for (const runKey of runKeys) {
    position += 1;
    await backlogs.saveTask({
      backlogId: saved.id as number,
      milestoneId: milestone.id as number,
      slug: `task-${position}`,
      title: runKey,
      description: '',
      repositories: ['shop'],
      covers: [],
      depends: [],
      files: [],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      fixesFlaky: null,
      status: 'merged',
      runKey,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'person',
      position,
      createdAt: at,
    });
  }
}

/** A `DoneLatelyService` built by hand over the app's repositories, with a fresh `RunListRows`. Call `close` when done. */
export function doneLately(app: TestingModule): { service: DoneLatelyService; rows: RunListRows; close: () => void } {
  const rows = new RunListRows(
    app.get(RunRepository),
    app.get(DocumentRepository),
    app.get(CommandRepository),
    app.get(BacklogRepository),
    app.get(PipelineService),
    app.get(Clock),
    app.get(EtaSummary),
    app.get(AppConfig),
    app.get(AgentCallRepository),
    app.get(FinalFiguresStore),
    app.get(LiveHub),
  );
  const queries = backlogQueriesOn(app, app.get(Clock));
  const figures = new DoneFigures(app.get(RunRepository), app.get(FinalFiguresStore));
  const service = new DoneLatelyService(rows, queries, figures);
  return { service, rows, close: () => rows.onModuleDestroy() };
}

/** How many plain runs `seedFinishedList` writes together. */
const PLAIN_BATCH = 10;

/**
 * A list of `total` finished runs: one created first that finished last, an epic with two subtasks, an accepted
 * milestone of three tasks, and plain runs that finished earlier. The log holds a row for each run that costs, and the
 * runs in `returns` record that many returns.
 */
export async function seedFinishedList(
  app: TestingModule,
  total: number,
  returns: Record<string, number> = {},
): Promise<void> {
  await seedFinished(app, 'created-first', {
    at: '2026-03-01T00:00:00.000Z',
    createdAt: '2024-01-01T00:00:00.000Z',
    usd: 9,
    returns: returns['created-first'],
  });
  await seedFinished(app, 'epic-1', { at: '2026-02-10T00:00:00.000Z', usd: 1, returns: returns['epic-1'] });
  await seedFinished(app, 'epic-1-a', {
    at: '2026-02-09T00:00:00.000Z',
    parent: 'epic-1',
    usd: 2,
    returns: returns['epic-1-a'],
  });
  await seedFinished(app, 'epic-1-b', {
    at: '2026-02-09T00:00:00.000Z',
    parent: 'epic-1',
    usd: 3,
    returns: returns['epic-1-b'],
  });
  const tasks = [
    ['task-a', '06:00', '08:00', 1],
    ['task-b', '07:00', '10:00', 2],
    ['task-c', '07:30', '12:00', 4],
  ] as const;
  for (const [key, created, merged, usd] of tasks) {
    await seedFinished(app, key, {
      at: `2026-02-20T${merged}:00.000Z`,
      createdAt: `2026-02-20T${created}:00.000Z`,
      usd,
      returns: returns[key],
    });
  }
  await seedAcceptedMilestone(
    app,
    'shop',
    1,
    tasks.map(([key]) => key),
  );
  // The plain runs share nothing, so each batch writes together: one awaited write per run took 20 s for 300 runs.
  for (let first = 1; first <= total - 7; first += PLAIN_BATCH) {
    const batch = Array.from({ length: Math.min(PLAIN_BATCH, total - 7 - first + 1) }, (_, offset) => first + offset);
    await Promise.all(
      batch.map((n) =>
        seedFinished(app, `plain-${n}`, {
          at: '2026-01-01T00:00:00.000Z',
          createdAt: new Date(Date.parse('2026-01-01T00:00:00.000Z') + n * 60_000).toISOString(),
          usd: 0.5,
          returns: returns[`plain-${n}`],
        }),
      ),
    );
  }
}
