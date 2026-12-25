import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { renderProjects } from '../config/agents/checkout-path';
import { REASON, SKIPPED_NOTE } from '../contract/states/run-state';
import { plannedReason } from '../history/backlog/task-rows';
import { DocumentRepository } from '../history/documents/document.repository';
import { CommandEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import type { TestApp } from './test-app';

/**
 * How a stored task stands: its run is working, an epic that works, planned and not started, done and waiting on its
 * merge with no merge request, held on the main wait, merged, skipped, or skipped before it started. An epic that waits
 * at implement on questions has the documents its routing reads, and a run that waits at research has one open question.
 */
export type StoredKind =
  | 'open'
  | 'epic'
  | 'epic-asking'
  | 'question-wait'
  | 'planned'
  | 'merge-wait'
  | 'main-wait'
  | 'merged'
  | 'skipped'
  | 'skipped-unstarted';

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
/** The head of main the stored rebase commands of the runs held on the main wait name. */
export const MAIN_HEAD = 'abc123';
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
  if (kind === 'epic-asking') {
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: REASON.asksPlanner, message: 'waiting for the backlog planner' },
    });
    run.epicAt = MERGED_AT;
  }
  if (kind === 'question-wait') writeRunState(run, { status: 'waiting', currentStep: 'research' });
  if (kind === 'merge-wait') writeRunState(run, { status: 'done', currentStep: 'done', doneAt: MERGED_AT });
  if (kind === 'merged') writeRunState(run, { status: 'done', currentStep: 'done', doneAt: MERGED_AT, merge: SHIPPED });
  if (kind === 'skipped')
    writeRunState(run, { status: 'done', reason: { code: REASON.skipped, message: SKIPPED_NOTE } });
  if (kind === 'skipped-unstarted')
    writeRunState(run, { status: 'waiting', reason: plannedReason('waiting for the backlog') });
  const inserted = await runs.insertRun(run);
  const documents = app.app.get(DocumentRepository);
  if (kind === 'epic-asking') {
    // Return notes and an open epic round: the epic's own agent fixes them, so the main move does not take it.
    await documents.putDocument(inserted, 'subtasks', JSON.stringify([{ id: 'a', title: 'a', status: 'waiting' }]));
    await documents.putDocument(inserted, 'return', 'Fix the failing check.');
    await documents.putDocument(inserted, 'epic_round', 'open\n');
  }
  if (kind === 'question-wait') await documents.putDocument(inserted, 'questions', '- Which store?\n');
}

/** The rebase the main wake sends a run held on the main wait, stored as done under the key the wake names: the next wake sends nothing. */
export async function storeWakeRebase(app: TestApp, runKey: string, repository: string): Promise<void> {
  const run = await app.app.get(RunRepository).findRun(runKey);
  if (!run) throw new Error(`no run ${runKey}`);
  const since = storedState(run).reason?.since ?? '';
  await app.app
    .get(DataSource)
    .getRepository(CommandEntity)
    .insert({
      id: randomUUID(),
      runId: run.id,
      scope: null,
      type: 'rebase',
      payload: '{}',
      idempotencyKey: `main-wait-${runKey}-${since}-${repository}@${MAIN_HEAD}`,
      expectedRevision: null,
      actor: null,
      state: 'succeeded',
      result: null,
      createdAt: MERGED_AT,
      updatedAt: MERGED_AT,
    });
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
