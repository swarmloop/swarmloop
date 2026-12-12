import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { OVERVIEW_RANGES, useOverviewRange } from './range';

const KEY = 'swarmloop.overview.range';

beforeEach(() => window.localStorage.clear());

describe('useOverviewRange', () => {
  it('offers Day, Week, 30 days and All, and starts on week', () => {
    expect(OVERVIEW_RANGES.map((option) => option.label)).toEqual(['Day', 'Week', '30 days', 'All']);
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('week');
  });

  it.each([
    ['7', 'week'],
    ['30', '30d'],
    ['0', 'all'],
    ['day', 'day'],
    ['30d', '30d'],
  ])('reads a stored %s as %s', (stored, expected) => {
    window.localStorage.setItem(KEY, stored);
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe(expected);
  });

  it.each(['fortnight', 'constructor', 'toString', '__proto__'])('keeps week for a stored %s', (stored) => {
    window.localStorage.setItem(KEY, stored);
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('week');
  });

  it('lets the period word of the URL win over the remembered range', () => {
    window.localStorage.setItem(KEY, 'day');
    window.history.pushState(null, '', '/?period=all');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('all');
  });

  it('ignores the old range word and keeps the remembered range', () => {
    window.localStorage.setItem(KEY, 'day');
    window.history.pushState(null, '', '/?range=all');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('day');
  });

  it('uses the remembered range when the URL has no word or an unknown one', () => {
    window.localStorage.setItem(KEY, '30');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('30d');
    window.history.pushState(null, '', '/?period=fortnight');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('30d');
  });

  it('pushes a change as a history entry, remembers it, and Back restores the previous range', async () => {
    window.history.pushState(null, '', '/?period=day');
    const hook = renderHook(() => useOverviewRange());
    act(() => hook.result.current[1]('all'));
    expect(window.location.search).toBe('?period=all');
    expect(hook.result.current[0]).toBe('all');
    expect(window.localStorage.getItem(KEY)).toBe('all');
    act(() => window.history.back());
    await waitFor(() => expect(hook.result.current[0]).toBe('day'));
  });

  it('keeps a choice in this browser', () => {
    const first = renderHook(() => useOverviewRange());
    act(() => first.result.current[1]('day'));
    expect(first.result.current[0]).toBe('day');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('day');
  });
});
