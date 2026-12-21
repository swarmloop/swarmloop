import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { useMilestoneWord } from './use-milestone-word';

let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => '/backlogs/x',
  useSearchParams: () => new URLSearchParams(search),
}));

const [crm] = overviewScopes();
const milestones = crm.milestones;

function select(
  query: string,
  list: OverviewMilestonePick[] = milestones,
  active: number | null = 1,
  hasItems = false,
) {
  search = query;
  window.history.pushState(null, '', `/backlogs/x${query ? `?${query}` : ''}`);
  return renderHook(() => useMilestoneWord(list, active, hasItems)).result.current;
}

beforeEach(() => {
  search = '';
});

describe('useMilestoneWord', () => {
  it('with no word picks the active milestone', () => {
    expect(select('').pick?.number).toBe(1);
  });

  it('with no active milestone picks the first one not done', () => {
    const list = milestones.map((pick, index) => ({ ...pick, status: index === 0 ? 'accepted' : 'queued' }));
    expect(select('', list as OverviewMilestonePick[], null).pick?.number).toBe(list[1].number);
  });

  it('picks the milestone a number names', () => {
    expect(select('milestone=0').pick?.title).toBe('Foundations');
  });

  it('picks All milestones for the word all', () => {
    expect(select('milestone=all').pick).toBeNull();
  });

  it('falls back to the default for an unknown word', () => {
    expect(select('milestone=99').pick?.number).toBe(1);
  });

  it('picks Backlog items for the word items when the backlog has one', () => {
    const selected = select('milestone=items', milestones, 1, true);
    expect(selected.items).toBe(true);
    expect(selected.pick).toBeNull();
  });

  it('falls back to the active milestone for the word items when the backlog has no item', () => {
    const selected = select('milestone=items', milestones, 1, false);
    expect(selected.items).toBe(false);
    expect(selected.pick?.number).toBe(1);
  });

  it('writes the word as a new history entry', () => {
    const selected = select('');
    const before = window.history.length;
    selected.setMilestone(2);
    expect(window.location.search).toBe('?milestone=2');
    expect(window.history.length).toBe(before + 1);
  });

  it('writes the word items, and a milestone number or all, as they were written before', () => {
    const selected = select('');
    selected.setMilestone('items');
    expect(window.location.search).toBe('?milestone=items');
    selected.setMilestone('all');
    expect(window.location.search).toBe('?milestone=all');
  });
});
