import { renderProjects } from '../config/agents/checkout-path';
import { REASON, SKIPPED_NOTE } from '../contract/states/run-state';
import { plannedReason } from '../history/backlog/task-rows';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import type { TestApp } from './test-app';

/**
 * How a stored task stands: its run is working, an epic that works, planned and not started, done and waiting on its
 * merge with no merge request, held on the main wait, merged, skipped, or skipped before it started.
 */
export type StoredKind =
  'open' | 'epic' | 'planned' | 'merge-wait' | 'main-wait' | 'merged' | 'skipped' | 'skipped-unstarted';

/** A task stored as its run's row. */
export interface StoredTask {
  backlogId: number;
  milestoneId: number;
  slug: string;
  key: string;
  position: number;
  kind: StoredKind;
}

const MERGED_AT = '2026-11-30T10:00:00Z';
const SHIPPED = { merged: { demo: { sha: 'abc', by: 'person', at: MERGED_AT, url: 'https://host.example/pull/1' } } };

/** A task is its run's row: this one is inserted in the state its kind says, with no flow of its own. */
export async function insertTask(app: TestApp, task: StoredTask): Promise<void> {
  const { slug, kind } = task;
  const runs = app.app.get(RunRepository);
  const run = Object.assign(runs.newWaitingRun(task.key, null, 'test-admin'), {
    backlogId: task.backlogId,
    milestoneId: task.milestoneId,
    taskId: slug,
    position: task.position,
    title: `Task ${slug}`,
    prompt: `Do ${slug}`,
    projects: renderProjects(['demo']),
    files: JSON.stringify([`src/${slug}.ts`]),
    taskStatus: ['merged', 'skipped', 'skipped-unstarted'].includes(kind)
      ? kind === 'merged'
        ? 'merged'
        : 'skipped'
      : null,
    merged: kind === 'merged' ? JSON.stringify({ demo: 'abc' }) : '{}',
  });
  if (kind === 'open') writeRunState(run, { status: 'running', currentStep: 'implement' });
  if (kind === 'planned') writeRunState(run, { status: 'waiting', reason: plannedReason('waiting for the backlog') });
  if (kind === 'epic') {
    writeRunState(run, { status: 'running', currentStep: 'implement' });
    run.epicAt = MERGED_AT;
  }
  if (kind === 'main-wait') {
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: REASON.waitsForMain, message: 'waits for a green main of demo' },
    });
  }
  if (kind === 'merge-wait') writeRunState(run, { status: 'done', currentStep: 'done', doneAt: MERGED_AT });
  if (kind === 'merged') writeRunState(run, { status: 'done', currentStep: 'done', doneAt: MERGED_AT, merge: SHIPPED });
  if (kind === 'skipped')
    writeRunState(run, { status: 'done', reason: { code: REASON.skipped, message: SKIPPED_NOTE } });
  if (kind === 'skipped-unstarted')
    writeRunState(run, { status: 'waiting', reason: plannedReason('waiting for the backlog') });
  await runs.insertRun(run);
}

/** Runs `store` as the rows are stored before any page opens: the dashboard is not told of each row, so no estimate or figure is worked out for them. */
export async function storedQuietly(app: TestApp, store: () => Promise<void>): Promise<void> {
  const quiet = jest.spyOn(app.app.get(LiveHub), 'changed').mockImplementation(() => undefined);
  try {
    await store();
  } finally {
    quiet.mockRestore();
  }
}
