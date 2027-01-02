import type { OverviewMilestonePick, OverviewScope, OverviewTime } from '@contract/api';
import type { BacklogFigures } from '@contract/backlog/figures';
import { hoursMinutes, money } from '../../../lib/format/format';

/** Whether the milestone is active and a task of it has started: only then its row shows figures, money and a bar. */
export function hasStarted(pick: OverviewMilestonePick): boolean {
  return pick.status === 'active' && pick.block.time.startedAt !== null;
}

/** The merged tasks over all the tasks of a milestone, at the right of its title; none for a milestone that has not started. */
export function mergedOfTotal(pick: OverviewMilestonePick): string | undefined {
  return hasStarted(pick) || pick.status === 'accepted'
    ? `${pick.block.tasks.merged}/${pick.block.tasks.total}`
    : undefined;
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

/** The money so far, in dollars and cents, and the counted time left of the active milestone, or its running count when there is none. */
export function activeWords(pick: OverviewMilestonePick, time: OverviewTime): { money: string; left: string } {
  const { leftMs } = time;
  return {
    money: money(pick.block.money.total.usd),
    left: leftMs === null ? `${pick.block.tasks.running} running` : `about ${hoursMinutes(leftMs)} left`,
  };
}

/** The milestones of a backlog in the panel's order: the newest first, by number highest first, whatever their status. */
export function panelMilestones(picks: OverviewMilestonePick[]): OverviewMilestonePick[] {
  return [...picks].sort((left, right) => right.number - left.number);
}

/** Every milestone of a backlog, by number; none while its figures are not known. */
export function milestonesByNumber(entry: BacklogFigures | null): OverviewMilestonePick[] {
  return entry ? [...entry.scope.milestones].sort((left, right) => left.number - right.number) : [];
}
