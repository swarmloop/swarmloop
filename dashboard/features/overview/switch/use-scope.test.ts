import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { useScope } from './use-scope';

let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(search),
}));

function select(query: string) {
  search = query;
  window.history.pushState(null, '', `/${query ? `?${query}` : ''}`);
  return renderHook(() => useScope(overviewScopes())).result.current;
}

beforeEach(() => {
  search = '';
});

describe('useScope', () => {
  it('with no word picks the first backlog with an active milestone and that milestone', () => {
    const selected = select('');
    expect(selected.scope?.backlog).toBe('inshop-crm-legacy-rewrite');
    expect(selected.milestone?.number).toBe(1);
  });

  it('backlog=all selects All backlogs with All milestones', () => {
    const selected = select('backlog=all&milestone=1');
    expect(selected.scope?.backlog).toBeNull();
    expect(selected.milestone).toBeNull();
  });

  it('milestone=all selects All milestones of the backlog', () => {
    const selected = select('backlog=swarmloop&milestone=all');
    expect(selected.scope?.backlog).toBe('swarmloop');
    expect(selected.milestone).toBeNull();
  });

  it('a named backlog and milestone are selected', () => {
    const selected = select('backlog=inshop-crm-legacy-rewrite&milestone=0');
    expect(selected.milestone?.title).toBe('Foundations');
  });

  it('an unknown backlog or milestone falls back to the default', () => {
    expect(select('backlog=nope').scope?.backlog).toBe('inshop-crm-legacy-rewrite');
    expect(select('backlog=swarmloop&milestone=9').milestone?.number).toBe(1);
  });

  it('a switch pushes the URL, and a new backlog drops the milestone word', () => {
    const selected = select('backlog=swarmloop&milestone=1');
    const before = window.history.length;
    selected.setMilestone('all');
    expect(window.location.search).toBe('?backlog=swarmloop&milestone=all');
    selected.setBacklog('inshop-crm-legacy-rewrite');
    expect(window.location.search).toBe('?backlog=inshop-crm-legacy-rewrite');
    expect(window.history.length).toBe(before + 2);
  });
});
