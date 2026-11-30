import { milestoneCost } from './milestone-cost';

describe('milestoneCost', () => {
  const tasks = [
    { milestoneId: 1, usd: 3.5 },
    { milestoneId: 1, usd: 1 },
    { milestoneId: 2, usd: 7 },
    { milestoneId: null, usd: 11 },
  ];

  it('adds the planner turns stored with the milestone to its tasks, which hold their subtasks', () => {
    expect(milestoneCost(1, tasks, new Map([[1, 0.5]]))).toEqual({ usd: 5, tasksUsd: 4.5, plannerUsd: 0.5 });
  });

  it('counts a turn in no milestone it was not stored with, and a backlog item in none', () => {
    expect(milestoneCost(2, tasks, new Map([[1, 0.5]]))).toEqual({ usd: 7, tasksUsd: 7, plannerUsd: 0 });
  });
});
