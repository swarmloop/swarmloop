import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverviewHeader } from './header';

afterEach(() => vi.useRealTimers());

describe('OverviewHeader', () => {
  it('names the section At a glance as an h2', () => {
    render(<OverviewHeader range="week" onRange={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 2, name: 'At a glance' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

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
