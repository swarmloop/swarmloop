import type { OverviewMilestonePick } from '@contract/api';
import { describe, expect, it } from 'vitest';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import {
  hasStarted,
  mergedOfTotal,
  milestonesByNumber,
  milestoneWord,
  panelMilestones,
  shownTaskCount,
} from './milestone-words';

const [working] = backlogFiguresView().backlogs;
const [accepted, active, queued] = working.scope.milestones as [
  OverviewMilestonePick,
  OverviewMilestonePick,
  OverviewMilestonePick,
];

describe('panelMilestones', () => {
  it('lists the newest milestone first, by number highest first, whatever its status', () => {
    const done = { ...accepted, number: 4, status: 'accepted' as const };
    const running = { ...active, number: 6, status: 'active' as const };
    const waiting = { ...queued, number: 7, status: 'queued' as const };
    const later = { ...queued, number: 9, status: 'queued' as const };
    const earlier = { ...queued, number: 5, status: 'queued' as const };

    const order = panelMilestones([done, waiting, later, running, earlier]).map((pick) => pick.status + pick.number);

    expect(order).toEqual(['queued9', 'queued7', 'active6', 'queued5', 'accepted4']);
  });

  it('leaves the list it is given as it was', () => {
    const picks = [accepted, active];
    panelMilestones(picks);

    expect(picks).toEqual([accepted, active]);
  });
});

describe('milestonesByNumber', () => {
  it('lists the scope milestones by number, and none without figures', () => {
    const entry = working;

    const numbers = milestonesByNumber(entry).map((pick) => pick.number);

    expect(numbers).toEqual([...numbers].sort((left, right) => left - right));
    expect(numbers).toHaveLength(entry.scope.milestones.length);
    expect(milestonesByNumber(null)).toEqual([]);
  });
});

describe('milestoneWord', () => {
  it('names a milestone by its number, and a task with no milestone as Backlog items', () => {
    expect(milestoneWord(8)).toBe('M8');
    expect(milestoneWord(null)).toBe('Backlog items');
  });
});

describe('shownTaskCount', () => {
  const items = { merged: 1, running: 1, waiting: 2, total: 4 };

  it("counts the scope's items when they are picked, whatever the milestones hold", () => {
    expect(shownTaskCount({ ...working.scope, items }, null, true)).toBe(4);
  });

  it('counts the picked milestone, or all of them, otherwise', () => {
    expect(shownTaskCount({ ...working.scope, items }, active, false)).toBe(active.block.tasks.total);
    expect(shownTaskCount({ ...working.scope, items }, null, false)).toBe(working.scope.all.tasks.total);
  });
});

describe('an active milestone that has not started', () => {
  const idle = { ...active, block: { ...active.block, time: { ...active.block.time, startedAt: null } } };

  it('shows no merged count, money or bar, as a queued one does', () => {
    expect(hasStarted(active)).toBe(true);
    expect(hasStarted(idle)).toBe(false);
    expect(mergedOfTotal(active)).toBe(`${active.block.tasks.merged}/${active.block.tasks.total}`);
    expect(mergedOfTotal(idle)).toBeUndefined();
  });
});
