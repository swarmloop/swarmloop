import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRobotStrip } from './robot-strip';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  // A write that succeeds clears any choice the browser refused to keep, so the next test starts from storage.
  const { result } = renderHook(() => useRobotStrip());
  act(() => result.current[1](true));
  window.localStorage.clear();
});

describe('useRobotStrip', () => {
  it('shows the strip by default', () => {
    const { result } = renderHook(() => useRobotStrip());

    expect(result.current[0]).toBe(true);
  });

  it('turns the strip off and on, and two hooks on the page follow the change at once', () => {
    const first = renderHook(() => useRobotStrip());
    const second = renderHook(() => useRobotStrip());

    act(() => first.result.current[1](false));
    expect(second.result.current[0]).toBe(false);

    act(() => second.result.current[1](true));
    expect(first.result.current[0]).toBe(true);
  });

  it('a new mount reads the choice the browser kept', () => {
    const writer = renderHook(() => useRobotStrip());
    act(() => writer.result.current[1](false));

    const mounted = renderHook(() => useRobotStrip());

    expect(mounted.result.current[0]).toBe(false);
  });

  it('shows the strip when the browser keeps nothing, and still applies a change to the open page', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { result } = renderHook(() => useRobotStrip());
    expect(result.current[0]).toBe(true);

    act(() => result.current[1](false));

    expect(result.current[0]).toBe(false);
  });
});
