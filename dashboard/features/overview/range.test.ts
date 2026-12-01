import { act, renderHook } from '@testing-library/react';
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

  it('keeps a choice in this browser', () => {
    const first = renderHook(() => useOverviewRange());
    act(() => first.result.current[1]('day'));
    expect(first.result.current[0]).toBe('day');
    expect(renderHook(() => useOverviewRange()).result.current[0]).toBe('day');
  });
});
