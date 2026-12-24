import type { BacklogTaskRecord } from './backlog.repository';
import { BacklogRepository } from './backlog.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { writeRunState, type RunStateChange } from '../run-state';

export async function withBacklogs(
  body: (backlogs: BacklogRepository, db: Awaited<ReturnType<typeof repositoryDatabase>>) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    await body(db.app.get(BacklogRepository), db);
  } finally {
    await db.close();
  }
}

export const NOW = '2026-11-12T10:00:00Z';

export function task(backlogId: number, slug: string, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: `${slug}-1`,
    attachmentsOwner: null,
    backlogId,
    milestoneId: null,
    slug,
    title: `Task ${slug}`,
    description: 'Do the work',
    repositories: ['web', 'server'],
    covers: ['M1.R1'],
    depends: ['other'],
    files: ['a.ts', 'b.ts'],
    proof: ['a.spec.ts'],
    attachments: [],
    manual: true,
    fixesMain: 'web',
    tunesChecks: null,
    status: 'pending',
    runKey: null,
    runState: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: { web: 'abc123' },
    madeBy: 'planner',
    position: 1,
    createdAt: NOW,
    ...overrides,
  };
}

export async function seedBacklog(backlogs: BacklogRepository, name = 'swarmloop') {
  return backlogs.saveBacklog({
    name,
    owner: 'ada',
    repositories: ['web', 'server'],
    mergeMode: 'ok',
    paused: true,
    createdAt: NOW,
  });
}

/** The run of a saved task starts: it takes a step, as the start command makes it, or the state `change` gives. */
export async function startRun(
  db: Awaited<ReturnType<typeof repositoryDatabase>>,
  key: string,
  change: RunStateChange = { status: 'running', currentStep: 'research', ownerPid: process.pid },
): Promise<void> {
  await db.app.get(RunRepository).change(key, (run) => {
    writeRunState(run, change);
  });
}
