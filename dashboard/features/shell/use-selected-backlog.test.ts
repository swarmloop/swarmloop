import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from './use-live-bridge';
import { backlogHref, useSelectedBacklog } from './index';

let pathname = '/';
let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryWrapper, null, createElement(LiveBridgeProvider, null, children));
}

async function selected(path: string, query = '', view: BacklogFiguresView = backlogFiguresView()) {
  pathname = path;
  search = query;
  window.history.pushState(null, '', `${path}${query ? `?${query}` : ''}`);
  vi.mocked(getBacklogFigures).mockResolvedValue(view);
  const { result } = renderHook(() => useSelectedBacklog(), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.backlogs.length).toBe(view.backlogs.length));
  return result;
}

beforeEach(() => {
  pathname = '/';
  search = '';
  vi.spyOn(window.history, 'pushState');
});

describe('useSelectedBacklog', () => {
  it('takes the backlog the path names on /backlogs/<name>, over the word', async () => {
    const result = await selected('/backlogs/swarmloop', 'in=billing');
    expect(result.current.name).toBe('swarmloop');
  });

  it('gives the default backlog for a name on /backlogs/<name> that the list does not hold', async () => {
    expect((await selected('/backlogs/unknown', 'in=billing')).current.name).toBe('inshop-crm-legacy-rewrite');
  });

  it('takes the `in` word elsewhere when it names a backlog', async () => {
    const result = await selected('/runs', 'in=billing');
    expect(result.current.name).toBe('billing');
  });

  it('picks the first backlog with an active milestone when no word names one', async () => {
    expect((await selected('/', 'in=nothing')).current.name).toBe('inshop-crm-legacy-rewrite');
    const view = backlogFiguresView();
    const [first, second, third] = view.backlogs;
    if (!first || !second || !third) throw new Error('fixture');
    const idle = { ...first, scope: { ...first.scope, activeMilestone: null } };
    expect((await selected('/', '', { ...view, backlogs: [idle, second, third] })).current.name).toBe('billing');
  });

  it('falls back to the first backlog, then to null', async () => {
    const view = backlogFiguresView();
    const idle = view.backlogs.map((entry) => ({ ...entry, scope: { ...entry.scope, activeMilestone: null } }));
    expect((await selected('/', '', { ...view, backlogs: idle })).current.name).toBe('inshop-crm-legacy-rewrite');
    pathname = '/';
    vi.mocked(getBacklogFigures).mockResolvedValue({ ...view, backlogs: [] });
    const { result } = renderHook(() => useSelectedBacklog(), { wrapper: Wrapper });
    await act(async () => {
      await vi.mocked(getBacklogFigures).mock.results.at(-1)?.value;
    });
    expect(result.current.name).toBeNull();
  });

  it('pushes the backlog path on a backlog page', async () => {
    const result = await selected('/backlogs/swarmloop');
    result.current.select('billing');
    expect(window.location.pathname).toBe('/backlogs/billing');
  });

  it('writes the `in` word and clears the milestone elsewhere', async () => {
    const result = await selected('/', 'milestone=2');
    result.current.select('billing');
    expect(window.location.search).toBe('?in=billing');
  });
});

describe('backlogHref', () => {
  it('adds the `in` word for a name and omits it for null', () => {
    expect(backlogHref('/runs', 'billing')).toBe('/runs?in=billing');
    expect(backlogHref('/runs', null)).toBe('/runs');
  });
});
