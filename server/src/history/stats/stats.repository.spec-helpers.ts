import type { MilestoneStatus } from '../../contract/backlog/backlog';
import { BacklogRepository, type BacklogTaskRecord } from '../backlog/backlog.repository';
import type { repositoryDatabase } from '../repository.spec-helpers';

const NOW = '2026-11-12T10:00:00Z';

export function task(backlogId: number, slug: string, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: `${slug}-1`,
    attachmentsOwner: null,
    backlogId,
    milestoneId: null,
    slug,
    title: `Task ${slug}`,
    description: 'Do the work',
    repositories: ['web'],
    covers: [],
    depends: [],
    files: [],
    proof: [],
    attachments: [],
    manual: false,
    fixesMain: null,
    fixesFlaky: null,
    status: 'pending',
    runKey: null,
    runState: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'planner',
    position: 1,
    createdAt: NOW,
    ...overrides,
  };
}

export function saveBacklog(backlogs: BacklogRepository, name: string) {
  return backlogs.saveBacklog({
    name,
    owner: 'ada',
    repositories: ['web'],
    mergeMode: 'ok',
    paused: true,
    createdAt: NOW,
  });
}

export function milestone(backlogId: number, number: number, status: MilestoneStatus) {
  return { backlogId, number, title: `Milestone ${number}`, goal: '', status, createdAt: NOW };
}

/** A backlog whose active milestone holds a task for each slug. */
export async function seedActiveMilestone(
  db: Awaited<ReturnType<typeof repositoryDatabase>>,
  slugs: string[],
): Promise<{ backlogId: number; milestoneId: number }> {
  const backlogs = db.app.get(BacklogRepository);
  const backlogId = (await saveBacklog(backlogs, `backlog-${slugs.join('-')}`)).id as number;
  const milestoneId = (await backlogs.saveMilestone(milestone(backlogId, 1, 'active'))).id as number;
  for (const [index, slug] of slugs.entries()) {
    await backlogs.saveTask(task(backlogId, slug, { milestoneId, position: index + 1 }));
  }
  return { backlogId, milestoneId };
}
