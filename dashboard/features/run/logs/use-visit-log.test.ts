import { renderHook, waitFor } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunLogPage } from '../../../lib/endpoints/endpoints';
import { visitView } from '../../../test/fixtures/fixtures';
import { LOG_CHUNK } from './paged-log';
import { useVisitLog } from './use-visit-log';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getRunLogPage: vi.fn() }));

describe('useVisitLog', () => {
  beforeEach(() => {
    vi.mocked(getRunLogPage).mockReset();
  });

  it('reads the last part of a stored log first, and earlier parts as the person scrolls up', async () => {
    vi.mocked(getRunLogPage)
      .mockResolvedValueOnce({ text: 'last\n', from: 500, length: 505 })
      .mockResolvedValueOnce({ text: 'middle\n', from: 100, length: 505 });
    const visit = visitView({ attemptId: 'att-1', logBytes: 505 });
    const { result } = renderHook(() => useVisitLog('run-1', 'implement', visit));

    await waitFor(() => expect(result.current.text).toBe('last\n'));
    expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'implement', 'att-1', { size: LOG_CHUNK });
    expect(result.current.hasEarlier).toBe(true);

    act(() => result.current.loadEarlier());
    await waitFor(() => expect(result.current.text).toBe('middle\nlast\n'));
    expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-1', { before: 500, size: LOG_CHUNK });
  });

  it('has no earlier part once the log is loaded from its first byte', async () => {
    vi.mocked(getRunLogPage).mockResolvedValue({ text: 'all\n', from: 0, length: 4 });
    const { result } = renderHook(() =>
      useVisitLog('run-1', 'implement', visitView({ attemptId: 'att-1', logBytes: 4 })),
    );

    await waitFor(() => expect(result.current.text).toBe('all\n'));
    expect(result.current.hasEarlier).toBe(false);
  });

  it('reads nothing for a visit with no log bytes', () => {
    const { result } = renderHook(() =>
      useVisitLog('run-1', 'implement', visitView({ attemptId: 'att-1', logBytes: 0 })),
    );

    expect(result.current.text).toBeNull();
    expect(getRunLogPage).not.toHaveBeenCalled();
  });
});
