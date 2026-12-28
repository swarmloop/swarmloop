import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOverview } from '../../lib/endpoints/endpoints';
import { emitted, receive, resetFakeSocket } from '../../test/environment/fake-socket';
import { overviewView } from '../../test/fixtures/overview-fixtures';
import { useOverview } from '.';
import { PartsWrapper } from './test-wrapper.spec-helpers';

vi.mock('../../lib/endpoints/endpoints', () => ({ getOverview: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  resetFakeSocket();
  vi.mocked(getOverview).mockReset();
});

describe('useOverview', () => {
  it('reads the Overview of the range it is given', async () => {
    vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
    const { result } = renderHook(() => useOverview('all'), { wrapper: PartsWrapper });
    await waitFor(() => expect(result.current?.range).toBe('all'));
    expect(getOverview).toHaveBeenCalledWith('all', expect.any(Number));
  });

  it('asks the server for the Overview while it is held and ends the watch on unmount', async () => {
    vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
    const { result, unmount } = renderHook(() => useOverview('week'), { wrapper: PartsWrapper });
    await waitFor(() => expect(result.current?.range).toBe('week'));
    expect(emitted).toHaveBeenCalledWith('overview', { range: 'week', tz: expect.any(Number) });
    expect(emitted).not.toHaveBeenCalledWith('overview', null);

    unmount();

    expect(emitted).toHaveBeenCalledWith('overview', null);
  });

  it('reads the Overview again after a reconnect', async () => {
    vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
    const { result } = renderHook(() => useOverview('week'), { wrapper: PartsWrapper });
    await waitFor(() => expect(result.current?.range).toBe('week'));
    act(() => receive('connect'));
    const before = vi.mocked(getOverview).mock.calls.length;
    act(() => receive('connect'));
    await waitFor(() => expect(vi.mocked(getOverview).mock.calls.length).toBe(before + 1));
  });
});
