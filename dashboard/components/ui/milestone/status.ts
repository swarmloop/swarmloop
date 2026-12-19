import type { OverviewBlock } from '@contract/api';

export type MilestoneStatusWords = 'Paused' | 'Done' | 'Not started' | 'In progress';

/** The words of a milestone's status line: a paused backlog is Paused, whatever its tasks do. */
export function milestoneStatusWords(paused: boolean, { time }: OverviewBlock): MilestoneStatusWords {
  if (paused) return 'Paused';
  if (time.finished) return 'Done';
  return time.startedAt === null ? 'Not started' : 'In progress';
}
