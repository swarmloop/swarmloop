import { renderProjects } from '../config/agents/checkout-path';
import { REASON } from '../contract/states/run-state';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import type { TestApp } from './test-app';

const QUEUED = { status: 'waiting', reason: { code: REASON.queued, message: 'queued for its turn' } } as const;

/** A backlog task's run stored as BacklogStart stores it at the claim: queued for its turn, with its prompt. It holds a place. */
export async function storeQueuedBacklogRun(app: TestApp, key: string): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = Object.assign(runs.newWaitingRun(key, null, 'test-admin'), {
    backlogId: 4,
    taskId: key.toLowerCase(),
    title: `Task ${key}`,
    prompt: `Do ${key}`,
    projects: renderProjects(['demo']),
  });
  writeRunState(run, QUEUED);
  await runs.insertRun(run);
}

/** A part of an epic stored queued for its turn, as SubtaskAsks queues it. It holds a place, and no start hands it back. */
export async function storeQueuedPart(app: TestApp, key: string): Promise<void> {
  const runs = app.app.get(RunRepository);
  const epic = await runs.openWaiting(`${key}-epic`, '/target');
  await runs.openSubtask(key, epic.id, 'part-a', 'test-admin');
  await runs.change(key, (run) => writeRunState(run, QUEUED));
}
