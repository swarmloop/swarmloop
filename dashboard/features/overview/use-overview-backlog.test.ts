import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklog, getBacklogChat } from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import { backlogChatView, backlogView, itemsPart } from '../../test/fixtures/backlog-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { useOverviewBacklog } from './use-overview-backlog';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklog: vi.fn(), getBacklogChat: vi.fn() }));
vi.mock('../../lib/endpoints/endpoints', () => ({ getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryWrapper, null, createElement(LiveBridgeProvider, null, children));
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(getBacklog).mockResolvedValue(backlogView({ owner: 'ada' }));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useOverviewBacklog', () => {
  it('reads the backlog once when it opens and tells whether the signed-in person owns it', async () => {
    const { result } = renderHook(() => useOverviewBacklog('swarmloop'), { wrapper });
    await settle();

    expect(getBacklog).toHaveBeenCalledTimes(1);
    expect(getBacklog).toHaveBeenCalledWith('swarmloop');
    expect(result.current.view?.mergeMode).toBe('green');
    expect(result.current.login).toBe('ada');
    expect(result.current.owner).toBe(true);
  });

  it('is not the owner when another person is signed in', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'grace' });
    const { result } = renderHook(() => useOverviewBacklog('swarmloop'), { wrapper });
    await settle();

    expect(result.current.owner).toBe(false);
  });

  it('takes merge mode and paused from a socket part with no second read', async () => {
    const { result } = renderHook(() => useOverviewBacklog('swarmloop'), { wrapper });
    await settle();

    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        message: null,
        items: itemsPart({ own: { repositories: ['shop'], mergeMode: 'ok', paused: true } }),
      }),
    );
    await settle();

    expect(result.current.view?.mergeMode).toBe('ok');
    expect(result.current.view?.paused).toBe(true);
    expect(getBacklog).toHaveBeenCalledTimes(1);
  });

  it('reads again once after a reconnect and not on the first connect', async () => {
    renderHook(() => useOverviewBacklog('swarmloop'), { wrapper });
    await settle();

    act(() => receive('connect'));
    await settle();
    expect(getBacklog).toHaveBeenCalledTimes(1);

    act(() => receive('disconnect'));
    act(() => receive('connect'));
    await settle();
    expect(getBacklog).toHaveBeenCalledTimes(2);
  });

  it('reads nothing on a window focus or as time passes', async () => {
    renderHook(() => useOverviewBacklog('swarmloop'), { wrapper });
    await settle();

    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });

    expect(getBacklog).toHaveBeenCalledTimes(1);
  });
});
