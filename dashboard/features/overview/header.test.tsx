import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverviewHeader } from './header';

afterEach(() => vi.useRealTimers());

describe('OverviewHeader', () => {
  it('shows the local time after mount and moves it each minute', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 30, 9, 5));
    render(<OverviewHeader range="week" onRange={vi.fn()} />);
    expect(screen.getByText(/09:05/)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText(/09:06/)).toBeInTheDocument();
  });

  it('stops the clock when it unmounts', () => {
    vi.useFakeTimers();
    const { unmount } = render(<OverviewHeader range="week" onRange={vi.fn()} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
