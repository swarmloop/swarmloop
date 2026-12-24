import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import type { MilestoneStatus } from '@contract/backlog/backlog';
import type { BacklogFigures } from '@contract/backlog/figures';
import type { StateWord } from '@contract/states/state-words';
import { milestoneIcon } from '../../../components/ui/status/milestone-icon';
import { hoursMinutes, money } from '../../../lib/format/format';

/** The merged tasks over all the tasks of a milestone, at the right of its title; none for a milestone that has not started. */
export function mergedOfTotal(pick: OverviewMilestonePick): string | undefined {
  const started = pick.status === 'active' || pick.status === 'accepted';
  return started ? `${pick.block.tasks.merged}/${pick.block.tasks.total}` : undefined;
}

/** The milestone a task row names: `M8`, or `Backlog items` for a task with no milestone. */
export function milestoneWord(milestone: number | null): string {
  return milestone === null ? 'Backlog items' : `M${milestone}`;
}

/** The task count of what the page shows: the scope's items when they are picked, else the milestone picked or all of them. */
export function shownTaskCount(scope: OverviewScope, pick: OverviewMilestonePick | null, itemsPicked: boolean): number {
  if (itemsPicked && scope.items !== null) return scope.items.total;
  return (pick?.block ?? scope.all).tasks.total;
}

/** The title of a milestone's row: `M2 · Checkout`. */
export function milestoneTitle(pick: OverviewMilestonePick): string {
  return `M${pick.number} · ${pick.title}`;
}

/** The money so far, in dollars and cents, and the time left of the active milestone, or its running count when the server knows no time left. */
export function activeWords(pick: OverviewMilestonePick): { money: string; left: string } {
  const { leftMs } = pick.block.time;
  return {
    money: money(pick.block.money.total.usd),
    left: leftMs === null ? `${pick.block.tasks.running} running` : `about ${hoursMinutes(leftMs)} left`,
  };
}

const STATUS_WORDS: Record<MilestoneStatus, StateWord> = {
  active: { word: 'Working', tip: '', tone: 'working', icon: milestoneIcon('active') },
  accepted: { word: 'Done', tip: '', tone: 'done', icon: milestoneIcon('accepted') },
  queued: { word: 'Not started', tip: '', tone: 'neutral', icon: milestoneIcon('queued') },
  proposed: { word: 'Not started', tip: '', tone: 'neutral', icon: milestoneIcon('proposed') },
};

/** The status icon's word of a milestone, through the one status icon. */
export function milestoneState(status: MilestoneStatus): StateWord {
  return STATUS_WORDS[status];
}

/** The milestones of a backlog in the panel's order: the newest first, by number highest first, whatever their status. */
export function panelMilestones(picks: OverviewMilestonePick[]): OverviewMilestonePick[] {
  return [...picks].sort((left, right) => right.number - left.number);
}

/** Every milestone of a backlog, the proposed ones too, by number; none while its figures are not known. */
export function milestonesByNumber(entry: BacklogFigures | null): OverviewMilestonePick[] {
  return entry ? [...entry.scope.milestones, ...entry.proposed].sort((left, right) => left.number - right.number) : [];
}
