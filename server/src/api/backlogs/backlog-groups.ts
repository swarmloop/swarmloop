import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { BacklogGroup } from '../../contract/backlog/figures';
import type { OverviewMilestonePick } from '../../contract/api';

/** Where a backlog stands: its group and the milestone its list row speaks of; null with no milestone. */
interface BacklogStanding {
  group: BacklogGroup;
  shown: number | null;
}

/**
 * Working while the active milestone has tasks and its time is not finished; done when every milestone is accepted;
 * otherwise not started. `milestones` is every milestone of the backlog, the proposed ones included; `active` is the
 * Overview's pick of the active milestone, if any.
 */
export function groupOf(input: {
  milestones: readonly { number: number; status: MilestoneStatus }[];
  active: OverviewMilestonePick | undefined;
}): BacklogStanding {
  const { milestones, active } = input;
  if (active && active.block.tasks.total > 0 && !active.block.time.finished) {
    return { group: 'working', shown: active.number };
  }
  if (milestones.length > 0 && milestones.every(({ status }) => status === 'accepted')) {
    return { group: 'done', shown: Math.max(...milestones.map(({ number }) => number)) };
  }
  if (active) return { group: 'not-started', shown: active.number };
  const next = milestones
    .filter(({ status }) => status !== 'accepted')
    .map(({ number }) => number)
    .sort((a, b) => a - b)[0];
  return { group: 'not-started', shown: next ?? null };
}
