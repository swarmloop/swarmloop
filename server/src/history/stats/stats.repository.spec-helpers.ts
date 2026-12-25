import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { BacklogRepository, BacklogTaskRecord } from '../backlog/backlog.repository';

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
    tunesChecks: null,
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
