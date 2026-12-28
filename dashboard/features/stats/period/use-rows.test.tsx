import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStatsRows } from '../../../lib/endpoints/endpoints';
import { statsPageOf, statsRowsAnswer } from '../../../test/fixtures/stats-answers';
import { useRows, type RowsChoice } from './use-rows';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getStatsRows: vi.fn() }));

const FIRST_TEN: RowsChoice = { sort: 'cost', order: 'desc', all: false };
const page = statsPageOf('30d');

beforeEach(() => {
  vi.mocked(getStatsRows).mockReset();
  vi.mocked(getStatsRows).mockImplementation(async (query) => {
    const search = new URLSearchParams({
      range: query.range,
      tz: String(query.tz),
      sort: query.sort,
      order: query.order,
      all: String(query.all),
    });
    return statsRowsAnswer(search);
  });
});

describe('useRows', () => {
  it('shows the first ten rows of the page with no read', () => {
    const { result } = renderHook(() => useRows(page, 0, FIRST_TEN));

    expect(result.current.rows).toBe(page.rows);
    expect(getStatsRows).not.toHaveBeenCalled();
  });

  it('reads the rows of Show all, and shows them when they arrive', async () => {
    const { result } = renderHook(() => useRows(page, 0, { ...FIRST_TEN, all: true }));

    expect(result.current.rows).toBeNull();
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(getStatsRows).toHaveBeenCalledTimes(1);
    expect(getStatsRows).toHaveBeenCalledWith(expect.objectContaining({ range: '30d', all: true }));
  });

  it('reads again when the page is replaced, and not when it is the same', async () => {
    const { rerender } = renderHook(({ current }) => useRows(current, 0, { ...FIRST_TEN, all: true }), {
      initialProps: { current: page },
    });
    await waitFor(() => expect(getStatsRows).toHaveBeenCalledTimes(1));

    rerender({ current: page });
    expect(getStatsRows).toHaveBeenCalledTimes(1);

    rerender({ current: statsPageOf('30d') });
    await waitFor(() => expect(getStatsRows).toHaveBeenCalledTimes(2));
  });

  it('shows the failure, and reads again on Retry', async () => {
    vi.mocked(getStatsRows).mockRejectedValueOnce(new Error('the database is busy'));
    const { result } = renderHook(() => useRows(page, 0, { ...FIRST_TEN, all: true }));

    await waitFor(() => expect(result.current.failed).toBe('the database is busy'));
    expect(result.current.rows).toBeNull();

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(result.current.failed).toBeNull();
    expect(getStatsRows).toHaveBeenCalledTimes(2);
  });

  it('clears a failed read once a later read of the same query succeeds', async () => {
    vi.mocked(getStatsRows).mockRejectedValueOnce(new Error('the database is busy'));
    const { result, rerender } = renderHook(({ current }) => useRows(current, 0, { ...FIRST_TEN, all: true }), {
      initialProps: { current: page },
    });
    await waitFor(() => expect(result.current.failed).toBe('the database is busy'));

    rerender({ current: statsPageOf('30d') });

    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(result.current.failed).toBeNull();
  });
});
