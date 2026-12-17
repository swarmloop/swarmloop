import type { OverviewMilestonePick } from '@contract/api';
import type { BacklogFigures } from '@contract/backlog/figures';
import { dayLabel, wholeDollars } from '../../../lib/format/format';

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

/** A time left as the list says it: `6 h 27 min`, `27 min`, or `under 1 min`. */
function leftIn(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return 'under 1 min';
  }
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** The money so far and the time left of a working backlog, or its running count when the server knows no time left. */
export function workingFigures(figures: BacklogFigures): { money: string; left: string } | null {
  const pick = shownPick(figures);
  if (pick === null) {
    return null;
  }
  const { leftMs } = pick.block.time;
  return {
    money: wholeDollars(pick.block.money.total.usd),
    left: leftMs === null ? `${pick.block.tasks.running} running` : `about ${leftIn(leftMs)} left`,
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

/** When a backlog not started last changed, after the milestone before the shown one when that one is done: `M1 done · last change 29 Nov`. */
export function changedWords(figures: BacklogFigures, now: Date): string {
  const change = `last change ${dayLabel(figures.changedAt, now)}`;
  const before = figures.scope.milestones.find((pick) => pick.number === (figures.shown ?? 0) - 1);
  return before?.status === 'accepted' ? `M${before.number} done · ${change}` : change;
}

/** The line of a done backlog, `M1 done · <day>` and then its money, which the row draws apart. */
export function doneLine(figures: BacklogFigures, now: Date): { words: string; money: string } | null {
  const pick = shownPick(figures);
  if (pick === null) {
    return null;
  }
  const { endAt } = pick.block.time;
  const words = [`M${pick.number} done`, ...(endAt === null ? [] : [dayLabel(endAt, now)])].join(' · ');
  return { words, money: wholeDollars(pick.block.money.total.usd) };
}
