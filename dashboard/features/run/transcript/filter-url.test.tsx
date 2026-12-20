import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { filterOf, useOutputFilter } from './filter-url';

describe('the filter of the Output tab in the URL', () => {
  it('reads an absent or unknown word as All and a known one as itself', () => {
    expect(filterOf(new URLSearchParams(''))).toBe('all');
    expect(filterOf(new URLSearchParams('filter=bogus'))).toBe('all');
    expect(filterOf(new URLSearchParams('filter=notes'))).toBe('notes');
  });

  it('writes a choice as a new history entry, and nothing for All', () => {
    const { result } = renderHook(() => useOutputFilter());
    const before = window.history.length;

    act(() => result.current[1]('commands'));
    expect(window.location.search).toBe('?filter=commands');
    expect(result.current[0]).toBe('commands');
    expect(window.history.length).toBe(before + 1);

    act(() => result.current[1]('all'));
    expect(window.location.search).toBe('');
    expect(result.current[0]).toBe('all');
  });
});
