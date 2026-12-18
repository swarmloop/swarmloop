import { describe, expect, it } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { pickMilestone } from './pick-milestone';

const [crm] = overviewScopes();
const milestones = crm.milestones;

function withStatuses(...statuses: OverviewMilestonePick['status'][]): OverviewMilestonePick[] {
  return milestones.map((pick, index) => ({ ...pick, status: statuses[index] ?? 'queued' }));
}

describe('pickMilestone', () => {
  it('picks the milestone a number names', () => {
    expect(pickMilestone(milestones, 1, '0')?.title).toBe('Foundations');
  });

  it('picks All milestones, null, for the word all', () => {
    expect(pickMilestone(milestones, 1, 'all')).toBeNull();
  });

  it('with no word or an unknown one picks the active milestone', () => {
    expect(pickMilestone(milestones, 1, null)?.number).toBe(1);
    expect(pickMilestone(milestones, 1, '99')?.number).toBe(1);
  });

  it('with no active milestone picks the first one not accepted', () => {
    const list = withStatuses('accepted');
    expect(pickMilestone(list, null, null)?.number).toBe(list[1].number);
  });

  it('with every milestone accepted picks the last one, and with none picks null', () => {
    const list = milestones.map((pick) => ({ ...pick, status: 'accepted' as const }));
    expect(pickMilestone(list, null, null)?.number).toBe(list[list.length - 1].number);
    expect(pickMilestone([], null, null)).toBeNull();
  });
});
