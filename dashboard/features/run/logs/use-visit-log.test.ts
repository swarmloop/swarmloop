import { renderHook, waitFor } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunLogPage } from '../../../lib/endpoints/endpoints';
import { visitView } from '../../../test/fixtures/fixtures';
import { LOG_CHUNK } from './paged-log';
import { useVisitLog } from './use-visit-log';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getRunLogPage: vi.fn() }));

const message = (text: string) => ({ type: 'note', text, code: null });

describe('useVisitLog', () => {
  beforeEach(() => {
    vi.mocked(getRunLogPage).mockReset();
  });

  it('reads the last part of a stored log first, and earlier parts as the person scrolls up', async () => {
    vi.mocked(getRunLogPage)
      .mockResolvedValueOnce({ text: 'last\n', from: 500, length: 505, messages: [message('last')] })
      .mockResolvedValueOnce({ text: 'middle\n', from: 100, length: 505, messages: [message('middle')] });
    const visit = visitView({ attemptId: 'att-1', logBytes: 505 });
    const { result } = renderHook(() => useVisitLog('run-1', 'implement', visit));

    await waitFor(() => expect(result.current.messages).toEqual([message('last')]));
    expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'implement', 'att-1', {
      size: LOG_CHUNK,
      messages: true,
    });
    expect(result.current.hasEarlier).toBe(true);

    act(() => result.current.loadEarlier());
    await waitFor(() => expect(result.current.messages).toEqual([message('middle'), message('last')]));
    expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-1', {
      before: 500,
      size: LOG_CHUNK,
      messages: true,
    });
  });

  it('has no earlier part once the log is loaded from its first byte', async () => {
    vi.mocked(getRunLogPage).mockResolvedValue({ text: 'all\n', from: 0, length: 4, messages: [message('all')] });
    const { result } = renderHook(() =>
      useVisitLog('run-1', 'implement', visitView({ attemptId: 'att-1', logBytes: 4 })),
    );

    await waitFor(() => expect(result.current.messages).toEqual([message('all')]));
    expect(result.current.hasEarlier).toBe(false);
  });

  it('reads nothing for a visit with no log bytes', () => {
    const { result } = renderHook(() =>
      useVisitLog('run-1', 'implement', visitView({ attemptId: 'att-1', logBytes: 0 })),
    );

    expect(result.current.messages).toBeNull();
    expect(getRunLogPage).not.toHaveBeenCalled();
  });
});
