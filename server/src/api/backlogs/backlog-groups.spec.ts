import type { OverviewBlock, OverviewMilestonePick } from '../../contract/api';
import { groupOf } from './backlog-groups';

function pick(number: number, total: number, finished: boolean): OverviewMilestonePick {
  const block = { tasks: { total }, time: { finished } } as OverviewBlock;
  return { number, title: `M${number}`, goal: '', status: 'active', block };
}

describe('groupOf', () => {
  it('is working while the active milestone has tasks and is not finished', () => {
    const milestones = [
      { number: 1, status: 'accepted' as const },
      { number: 2, status: 'active' as const },
    ];
    expect(groupOf({ milestones, active: pick(2, 5, false) })).toEqual({ group: 'working', shown: 2 });
  });

  it('is not started with the next milestone not done when no milestone is active', () => {
    const milestones = [
      { number: 1, status: 'accepted' as const },
      { number: 3, status: 'queued' as const },
      { number: 2, status: 'proposed' as const },
    ];
    expect(groupOf({ milestones, active: undefined })).toEqual({ group: 'not-started', shown: 2 });
  });

  it('is not started, showing the active milestone, while it has no task yet', () => {
    const milestones = [{ number: 1, status: 'active' as const }];
    expect(groupOf({ milestones, active: pick(1, 0, false) })).toEqual({ group: 'not-started', shown: 1 });
  });

  it('is done with the last milestone when every one is accepted', () => {
    const milestones = [
      { number: 1, status: 'accepted' as const },
      { number: 2, status: 'accepted' as const },
    ];
    expect(groupOf({ milestones, active: undefined })).toEqual({ group: 'done', shown: 2 });
  });

  it('is not done while a proposed milestone is left', () => {
    const milestones = [
      { number: 1, status: 'accepted' as const },
      { number: 2, status: 'proposed' as const },
    ];
    expect(groupOf({ milestones, active: undefined })).toEqual({ group: 'not-started', shown: 2 });
  });

  it('is not started with nothing shown when there is no milestone', () => {
    expect(groupOf({ milestones: [], active: undefined })).toEqual({ group: 'not-started', shown: null });
  });
});
