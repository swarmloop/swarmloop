import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeptChoice } from './kept-choice';

const FIRST = 'swarmloop.test.first';
const SECOND = 'swarmloop.test.second';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  // A write that succeeds clears the choice the browser refused to keep, so the next test starts from storage.
  for (const key of [FIRST, SECOND]) {
    const { result } = renderHook(() => useKeptChoice(key));
    act(() => result.current[1](''));
  }
  window.localStorage.clear();
});

describe('useKeptChoice', () => {
  it('reads nothing when the browser keeps no value for the key', () => {
    const { result } = renderHook(() => useKeptChoice(FIRST));

    expect(result.current[0]).toBeNull();
  });

  it('keeps the value under its key, and a new mount reads it', () => {
    const writer = renderHook(() => useKeptChoice(FIRST));
    act(() => writer.result.current[1]('kept'));

    const mounted = renderHook(() => useKeptChoice(FIRST));

    expect(window.localStorage.getItem(FIRST)).toBe('kept');
    expect(mounted.result.current[0]).toBe('kept');
  });

  it('two keys do not touch each other', () => {
    const first = renderHook(() => useKeptChoice(FIRST));
    const second = renderHook(() => useKeptChoice(SECOND));

    act(() => first.result.current[1]('one'));

    expect(first.result.current[0]).toBe('one');
    expect(second.result.current[0]).toBeNull();
  });

  it('still follows each key on the open page when the browser refuses to keep a value', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const first = renderHook(() => useKeptChoice(FIRST));
    const second = renderHook(() => useKeptChoice(SECOND));

    act(() => first.result.current[1]('one'));
    expect(first.result.current[0]).toBe('one');
    expect(second.result.current[0]).toBeNull();

    act(() => second.result.current[1]('two'));
    expect(second.result.current[0]).toBe('two');
    expect(first.result.current[0]).toBe('one');
  });
});
