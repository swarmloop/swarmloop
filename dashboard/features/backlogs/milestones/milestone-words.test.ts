import type { OverviewMilestonePick } from '@contract/api';
import { describe, expect, it } from 'vitest';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { milestonesByNumber, panelMilestones } from './milestone-words';

const [working] = backlogFiguresView().backlogs;
const [accepted, active, queued] = working.scope.milestones as [
  OverviewMilestonePick,
  OverviewMilestonePick,
  OverviewMilestonePick,
];

describe('panelMilestones', () => {
  it('puts the active milestone first, then the queued, the proposed and the accepted ones, by number within a status', () => {
    const proposed = { ...queued, number: 7, status: 'proposed' as const };
    const later = { ...queued, number: 9, status: 'queued' as const };
    const earlier = { ...queued, number: 5, status: 'queued' as const };

    const order = panelMilestones([accepted, proposed, later, active, earlier]).map(
      (pick) => pick.status + pick.number,
    );

    expect(order).toEqual([`active${active.number}`, 'queued5', 'queued9', 'proposed7', `accepted${accepted.number}`]);
  });

  it('leaves the list it is given as it was', () => {
    const picks = [accepted, active];
    panelMilestones(picks);

    expect(picks).toEqual([accepted, active]);
  });
});

describe('milestonesByNumber', () => {
  it('lists the scope milestones and the proposed ones by number, and none without figures', () => {
    const proposed = { ...queued, number: 0, status: 'proposed' as const };
    const entry = { ...working, proposed: [proposed] };

    const numbers = milestonesByNumber(entry).map((pick) => pick.number);

    expect(numbers).toEqual([...numbers].sort((left, right) => left - right));
    expect(numbers).toHaveLength(entry.scope.milestones.length + 1);
    expect(milestonesByNumber(null)).toEqual([]);
  });
});
