import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView, RunSummary } from '@contract/api';
import { flowView, runSummary } from '../../test/fixtures/fixtures';
import { useRunsList } from '../runs';
import { useActiveList, usePanelPage } from '../shell';
import type * as ShellModule from '../shell';
import { usePageBacklog } from './use-page-backlog';

vi.mock('../shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  usePanelPage: vi.fn(),
  useActiveList: vi.fn(),
}));
vi.mock('../runs', () => ({ useRunsList: vi.fn() }));

let shown: RunSummary[] = [];
let active: RunSummary[] = [];

function listed(key: string, backlog: string | null): RunSummary {
  return { ...runSummary(), key, backlog: backlog === null ? undefined : { name: backlog, milestone: 1 } };
}

function reported(): unknown {
  return vi.mocked(usePanelPage).mock.calls.at(-1)?.[0];
}

function render(runKey: string, flow: FlowView | null) {
  return renderHook(({ key, view }: { key: string; view: FlowView | null }) => usePageBacklog(key, view), {
    initialProps: { key: runKey, view: flow },
  });
}

beforeEach(() => {
  shown = [];
  active = [];
  vi.mocked(useRunsList).mockImplementation(() => ({ runs: shown }) as unknown as ReturnType<typeof useRunsList>);
  vi.mocked(useActiveList).mockImplementation(() => ({ runs: active }) as unknown as ReturnType<typeof useActiveList>);
});

describe('usePageBacklog', () => {
  it('shows the backlog of a loading run from its list row, and keeps it after the list lets the row go', () => {
    shown = [listed('r-1', 'billing')];
    const { rerender } = render('r-1', null);
    expect(reported()).toEqual({ backlog: 'billing', task: null, run: 'r-1', loaded: false });

    shown = [];
    rerender({ key: 'r-1', view: null });
    expect(reported()).toEqual({ backlog: 'billing', task: null, run: 'r-1', loaded: false });
  });

  it('shows the backlog of a loading run that the active runs hold', () => {
    active = [listed('r-1', 'shop')];
    render('r-1', null);

    expect(reported()).toEqual({ backlog: 'shop', task: null, run: 'r-1', loaded: false });
  });

  it('shows no name for a loading run that no list holds', () => {
    render('r-1', null);

    expect(reported()).toEqual({ backlog: null, task: null, run: 'r-1', loaded: false });
  });

  it('shows a loading part the backlog of its epic row, which holds the list row of the part', () => {
    active = [listed('e-1', 'billing'), { ...listed('e-1-1', null), parentKey: 'e-1' }];
    render('e-1-1', null);

    expect(reported()).toEqual({ backlog: 'billing', task: null, run: 'e-1-1', loaded: false });
  });

  it('shows the loaded run its own backlog and task', () => {
    render('r-1', flowView({ key: 'r-1', backlog: { name: 'swarmloop', milestone: 3, task: 'b04' } }));

    expect(reported()).toEqual({ backlog: 'swarmloop', task: 'b04', run: 'r-1', loaded: true });
  });

  it('shows a part the epic backlog of its epic', () => {
    render('r-1', flowView({ key: 'r-1', epicBacklog: 'billing' }));

    expect(reported()).toEqual({ backlog: 'billing', task: null, run: 'r-1', loaded: true });
  });

  it('does not take the backlog of the previous run while the next run loads', () => {
    render('r-2', flowView({ key: 'r-1', backlog: { name: 'swarmloop', milestone: 3 } }));

    expect(reported()).toEqual({ backlog: null, task: null, run: 'r-2', loaded: false });
  });
});
