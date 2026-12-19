import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { useScope } from './use-scope';

let search = '';
let selected: string | null = 'inshop-crm-legacy-rewrite';
vi.mock('../shell/use-selected-backlog', () => ({
  useSelectedBacklog: () => ({ name: selected, backlogs: [], select: vi.fn() }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(search),
}));

function select(query: string, backlog: string | null = 'inshop-crm-legacy-rewrite') {
  search = query;
  selected = backlog;
  window.history.pushState(null, '', `/${query ? `?${query}` : ''}`);
  return renderHook(() => useScope(overviewScopes())).result.current;
}

beforeEach(() => {
  search = '';
});

describe('useScope', () => {
  it('follows the selected backlog and picks its active milestone', () => {
    const picked = select('');
    expect(picked.scope?.backlog).toBe('inshop-crm-legacy-rewrite');
    expect(picked.milestone?.number).toBe(1);
    expect(select('', 'swarmloop').scope?.backlog).toBe('swarmloop');
  });

  it('has no All scope: the `backlog` word is ignored and no selection gives no scope', () => {
    expect(select('backlog=all').scope?.backlog).toBe('inshop-crm-legacy-rewrite');
    expect(select('', null).scope).toBeNull();
    expect(select('', 'nope').scope).toBeNull();
  });

  it('milestone=all selects All milestones of the backlog', () => {
    const picked = select('milestone=all', 'swarmloop');
    expect(picked.scope?.backlog).toBe('swarmloop');
    expect(picked.milestone).toBeNull();
  });

  it('a named milestone is selected, and an unknown one falls back to the active milestone', () => {
    expect(select('milestone=0').milestone?.title).toBe('Foundations');
    expect(select('milestone=9', 'swarmloop').milestone?.number).toBe(1);
  });

  it('setMilestone pushes the milestone word as a new history entry', () => {
    const picked = select('in=swarmloop&milestone=1', 'swarmloop');
    const before = window.history.length;
    picked.setMilestone('all');
    expect(window.location.search).toBe('?in=swarmloop&milestone=all');
    expect(window.history.length).toBe(before + 1);
  });
});
