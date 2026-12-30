import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { runSummary } from '../../test/fixtures/fixtures';
import { wholeRuns } from './use-live-bridge.spec-helpers';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from './use-live-bridge';
import { SidePanelProvider, backlogHref, usePanelPage, useSelectedBacklog } from './index';

const routerPush = vi.hoisted(() => vi.fn());
let pathname = '/';
let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: routerPush }),
}));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return createElement(
    QueryWrapper,
    null,
    createElement(LiveBridgeProvider, null, createElement(SidePanelProvider, null, children)),
  );
}

/** What a run's page reports about its run, the way the run page does. */
interface Report {
  backlog: string | null;
  run: string;
  loaded: boolean;
}

async function selected(path: string, query = '', view: BacklogFiguresView = backlogFiguresView(), report?: Report) {
  pathname = path;
  search = query;
  window.history.pushState(null, '', `${path}${query ? `?${query}` : ''}`);
  vi.mocked(getBacklogFigures).mockResolvedValue(view);
  const { result } = renderHook(
    () => {
      usePanelPage({ task: null, ...(report ?? { backlog: null }) });
      return useSelectedBacklog();
    },
    { wrapper: Wrapper },
  );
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

  it('takes the `backlog` filter on /runs over the `in` word', async () => {
    expect((await selected('/runs', 'backlog=swarmloop&in=billing')).current.name).toBe('swarmloop');
  });

  it('picks the first backlog with an active milestone when no word names one', async () => {
    expect((await selected('/', 'in=nothing')).current.name).toBe('inshop-crm-legacy-rewrite');
    const view = backlogFiguresView();
    const [first, second, third] = view.backlogs;
    if (!first || !second || !third) throw new Error('fixture');
    const idle = { ...first, scope: { ...first.scope, activeMilestone: null } };
    window.sessionStorage.clear();
    expect((await selected('/', '', { ...view, backlogs: [idle, second, third] })).current.name).toBe('billing');
  });

  it('takes the backlog selected before in this tab when no word names one', async () => {
    window.sessionStorage.setItem('selected-backlog', 'billing');
    expect((await selected('/', 'in=nothing')).current.name).toBe('billing');
  });

  it('ignores a remembered backlog that the list does not hold', async () => {
    window.sessionStorage.setItem('selected-backlog', 'gone');
    expect((await selected('/')).current.name).toBe('inshop-crm-legacy-rewrite');
  });

  it('remembers the name it shows once the list is loaded', async () => {
    await selected('/backlogs/swarmloop');
    expect(window.sessionStorage.getItem('selected-backlog')).toBe('swarmloop');
  });

  it('shows the same names when the browser refuses its tab store: the page name, then the default', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is disabled');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage is disabled');
    });
    try {
      expect((await selected('/backlogs/swarmloop')).current.name).toBe('swarmloop');
      expect((await selected('/')).current.name).toBe('inshop-crm-legacy-rewrite');
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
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
    const result = await selected('/backlogs/swarmloop', 'milestone=4');
    result.current.select('billing');
    expect(window.location.pathname).toBe('/backlogs/billing');
    expect(window.location.search).toBe('');
  });

  it('writes the `in` word and clears the milestone elsewhere', async () => {
    const result = await selected('/', 'milestone=2');
    result.current.select('billing');
    expect(window.location.search).toBe('?in=billing');
  });

  it('writes the `backlog` filter and the `in` word on /runs with a filter, and clears `from`', async () => {
    const result = await selected('/runs', 'backlog=swarmloop&from=cursor-1');
    result.current.select('billing');
    expect(window.location.search).toBe('?backlog=billing&in=billing');
  });

  it('writes the `in` word on /runs without a filter and keeps the other words', async () => {
    const result = await selected('/runs', 'in=swarmloop&from=cursor-1');
    result.current.select('billing');
    expect(window.location.search).toBe('?in=billing&from=cursor-1');
  });
});

describe('useSelectedBacklog on a run', () => {
  const run = '/runs/r-1';

  it('shows the backlog the loading run holds in its list row', async () => {
    const result = await selected(run, '', backlogFiguresView(), { backlog: 'billing', run: 'r-1', loaded: false });
    expect(result.current.name).toBe('billing');
  });

  it('shows no name while a loading run has no row, never the `in` word or the default', async () => {
    const result = await selected(run, 'in=billing', backlogFiguresView(), {
      backlog: null,
      run: 'r-1',
      loaded: false,
    });
    expect(result.current.name).toBeNull();
  });

  it('shows the backlog of the active row of the run before its page reports it', async () => {
    pathname = run;
    vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
    const { result } = renderHook(
      () => {
        usePanelPage({ task: null, backlog: 'swarmloop', run: 'r-0', loaded: true });
        return useSelectedBacklog();
      },
      { wrapper: Wrapper },
    );
    act(() =>
      receive('runs', wholeRuns([{ ...runSummary(), key: 'r-1', backlog: { name: 'billing', milestone: 1 } }])),
    );

    await waitFor(() => expect(result.current.name).toBe('billing'));
  });

  it('keeps the epic backlog for a part picked in an open epic while it loads', async () => {
    pathname = '/runs/e-1-1';
    vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
    const rows = [
      { ...runSummary(), key: 'e-1', backlog: { name: 'billing', milestone: 1 } },
      { ...runSummary(), key: 'e-1-1', parentKey: 'e-1' },
    ];
    const { result } = renderHook(
      () => {
        usePanelPage({ task: null, backlog: null, run: 'e-1', loaded: true });
        return useSelectedBacklog();
      },
      { wrapper: Wrapper },
    );
    act(() => receive('runs', wholeRuns(rows)));

    await waitFor(() => expect(result.current.name).toBe('billing'));
  });

  it('gives null for a report of another run, never the word', async () => {
    const result = await selected(run, 'in=billing', backlogFiguresView(), {
      backlog: 'swarmloop',
      run: 'r-2',
      loaded: true,
    });
    expect(result.current.name).toBeNull();
  });

  it('gives null with no report at all', async () => {
    expect((await selected(run, 'in=billing')).current.name).toBeNull();
  });

  it('shows the loaded run its backlog, over the word', async () => {
    const result = await selected(run, 'in=billing', backlogFiguresView(), {
      backlog: 'swarmloop',
      run: 'r-1',
      loaded: true,
    });
    expect(result.current.name).toBe('swarmloop');
  });

  it('keeps the backlog selected before for a loaded run of no backlog', async () => {
    window.sessionStorage.setItem('selected-backlog', 'billing');
    const result = await selected(run, '', backlogFiguresView(), { backlog: null, run: 'r-1', loaded: true });
    expect(result.current.name).toBe('billing');
  });

  it('gives the default for a loaded run of no backlog with nothing remembered', async () => {
    const result = await selected(run, '', backlogFiguresView(), { backlog: null, run: 'r-1', loaded: true });
    expect(result.current.name).toBe('inshop-crm-legacy-rewrite');
  });

  it('does not remember a loading run without a name', async () => {
    await selected(run, '', backlogFiguresView(), { backlog: null, run: 'r-1', loaded: false });
    expect(window.sessionStorage.getItem('selected-backlog')).toBeNull();
  });

  it('picks another backlog by the Overview and keeps only the planner word', async () => {
    const result = await selected(run, 'planner=main&about=t-1', backlogFiguresView(), {
      backlog: 'swarmloop',
      run: 'r-1',
      loaded: true,
    });
    result.current.select('billing');
    expect(routerPush).toHaveBeenCalledWith('/?in=billing&planner=main');
  });

  it('does nothing when the picked backlog is the one selected', async () => {
    const result = await selected(run, '', backlogFiguresView(), { backlog: 'swarmloop', run: 'r-1', loaded: true });
    result.current.select('swarmloop');
    expect(routerPush).not.toHaveBeenCalled();
  });
});

describe('backlogHref', () => {
  it('adds the `in` word for a name and omits it for null', () => {
    expect(backlogHref('/runs', 'billing')).toBe('/runs?in=billing');
    expect(backlogHref('/runs', null)).toBe('/runs');
  });
});
