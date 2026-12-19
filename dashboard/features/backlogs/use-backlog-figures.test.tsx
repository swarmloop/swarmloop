import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { useBacklogFigures } from './use-backlog-figures';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());
vi.mock('../shell', async () => {
  const bridge = await import('../shell/use-live-bridge');
  const { useOnReconnect } = await import('../shell/live/use-on-reconnect');
  return {
    LiveBridgeProvider: bridge.LiveBridgeProvider,
    useLiveWatch: bridge.useLiveWatch,
    useLiveMessage: bridge.useLiveMessage,
    useOnReconnect,
  };
});

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
});

describe('useBacklogFigures', () => {
  it('loads the figures with the time zone offset', async () => {
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });

    expect(result.current.figures).toBeNull();
    await waitFor(() => expect(result.current.figures?.backlogs).toHaveLength(3));
    expect(getBacklogFigures).toHaveBeenCalledWith(new Date().getTimezoneOffset());
  });

  it('applies the parts of the figures watch: a whole view replaces, changed keys merge', async () => {
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.figures).not.toBeNull());
    const tz = new Date().getTimezoneOffset();

    act(() => receive('figures', { tz, part: { view: { ...backlogFiguresView(), backlogs: [] } } }));
    await waitFor(() => expect(result.current.figures?.backlogs).toHaveLength(0));

    const whole = backlogFiguresView();
    act(() => receive('figures', { tz, part: { changed: { backlogs: whole.backlogs }, removed: [] } }));
    await waitFor(() => expect(result.current.figures?.backlogs).toHaveLength(3));
    expect(getBacklogFigures).toHaveBeenCalledTimes(1);
  });

  it('ignores a part for another time zone', async () => {
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.figures).not.toBeNull());
    const tz = new Date().getTimezoneOffset();

    act(() => receive('figures', { tz: tz + 60, part: { view: { ...backlogFiguresView(), backlogs: [] } } }));
    await act(async () => {});

    expect(result.current.figures?.backlogs).toHaveLength(3);
  });

  it('does not read again when a backlog event arrives', async () => {
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.figures).not.toBeNull());

    act(() => receive('backlog', { backlog: 'billing', message: null }));
    await act(async () => {});

    expect(getBacklogFigures).toHaveBeenCalledTimes(1);
  });

  it('reads again after a reconnect, and nothing extra on the first connect', async () => {
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.figures).not.toBeNull());

    act(() => receive('connect'));
    await act(async () => {});
    expect(getBacklogFigures).toHaveBeenCalledTimes(1);

    vi.mocked(getBacklogFigures).mockResolvedValue({ ...backlogFiguresView(), backlogs: [] });
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await waitFor(() => expect(result.current.figures?.backlogs).toHaveLength(0));
  });

  it('returns the error text when the read fails', async () => {
    vi.mocked(getBacklogFigures).mockRejectedValue(new Error('server is down'));
    const { result } = renderHook(() => useBacklogFigures(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.error).toBe('server is down'));
    expect(result.current.figures).toBeNull();
  });
});
