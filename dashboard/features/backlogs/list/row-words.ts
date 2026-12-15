import type { OverviewMilestonePick } from '@contract/api';
import type { BacklogFigures } from '@contract/backlog/figures';
import { dayLabel, duration, money } from '../../../lib/format/format';

/** The milestone the row speaks of: the shown number among the scope's milestones, else among the proposed ones. */
export function shownPick(figures: BacklogFigures): OverviewMilestonePick | null {
  if (figures.shown === null) {
    return null;
  }
  const same = (pick: OverviewMilestonePick): boolean => pick.number === figures.shown;
  return figures.scope.milestones.find(same) ?? figures.proposed.find(same) ?? null;
}

/** The merged tasks over all the tasks of the shown milestone, at the right of the name; none for a backlog not started. */
export function mergedOfTotal(figures: BacklogFigures): string | null {
  const pick = shownPick(figures);
  if (figures.group === 'not-started' || pick === null) {
    return null;
  }
  return `${pick.block.tasks.merged}/${pick.block.tasks.total}`;
}

/** The milestone's number and title of a working backlog. */
export function workingLine(figures: BacklogFigures): string {
  const pick = shownPick(figures);
  return pick === null ? '' : `M${pick.number} · ${pick.title}`;
}

/** The money so far and the time left of a working backlog, or its running count when the server knows no time left. */
export function workingFigures(figures: BacklogFigures): { money: string; left: string } | null {
  const pick = shownPick(figures);
  if (pick === null) {
    return null;
  }
  const { leftMs } = pick.block.time;
  return {
    money: money(pick.block.money.total.usd),
    left: leftMs === null ? `${pick.block.tasks.running} running` : `about ${duration(leftMs)} left`,
  };
}

/** How many tasks of the active milestone are blocked, in words; null while none is. */
export function blockedWords(figures: BacklogFigures): string | null {
  const blocked = figures.active?.blocked ?? 0;
  return blocked > 0 ? `${blocked} blocked` : null;
}

/** The milestone words of a backlog not started: `M2 not started · <title>` or `M1 · no tasks yet`. */
export function notStartedLine(figures: BacklogFigures): string {
  const pick = shownPick(figures);
  if (pick === null) {
    return '';
  }
  return pick.block.tasks.total === 0
    ? `M${pick.number} · no tasks yet`
    : `M${pick.number} not started · ${pick.title}`;
}

/** When a backlog not started last changed. */
export function changedWords(figures: BacklogFigures, now: Date): string {
  return `last change ${dayLabel(figures.changedAt, now)}`;
}

/** The line of a done backlog: `M1 done · <day> · <money>`. */
export function doneLine(figures: BacklogFigures, now: Date): string {
  const pick = shownPick(figures);
  if (pick === null) {
    return '';
  }
  const { endAt } = pick.block.time;
  const day = endAt === null ? [] : [dayLabel(endAt, now)];
  return [`M${pick.number} done`, ...day, money(pick.block.money.total.usd)].join(' · ');
}
