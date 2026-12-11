import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { OverviewBucket } from '@contract/api';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { PeriodChart } from './chart';

function dayBuckets(): OverviewBucket[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    start: `2026-01-07T${String(hour).padStart(2, '0')}:00:00.000Z`,
    label: `${String(hour).padStart(2, '0')}:00`,
    usd: hour < 10 && hour > 7 ? 2 : 0,
    merged: hour === 9 ? 3 : 0,
    future: hour > 10,
  }));
}

describe('PeriodChart', () => {
  it('writes the sentence of the week and a bar for each day with the tasks merged above it', () => {
    const { period } = overviewView();
    render(<PeriodChart period={period} range="week" />);
    expect(screen.getByText(/22 tasks merged this week for \$55\.20/)).toBeInTheDocument();
    expect(screen.getAllByTestId('period-bar')).toHaveLength(7);
    expect(screen.getByText('1 Jan')).toBeInTheDocument();
    expect(screen.getByText('7 Jan')).toBeInTheDocument();
    expect(screen.getByText(/the number above a bar is the tasks merged/)).toBeInTheDocument();
    expect(screen.getByText(/Busiest day: 4 Jan/)).toBeInTheDocument();
  });

  it('draws 24 hours for Day, labels every third hour and leaves hours to come empty', () => {
    render(<PeriodChart period={{ ...overviewView().period, buckets: dayBuckets(), busiest: 8 }} range="day" />);
    const bars = screen.getAllByTestId('period-bar');
    expect(bars).toHaveLength(24);
    expect(bars.filter((bar) => bar.dataset.future === 'true')).toHaveLength(13);
    expect(screen.getByText('00:00')).toBeInTheDocument();
    expect(screen.getByText('09:00')).toBeInTheDocument();
    expect(screen.queryByText('10:00')).toBeNull();
    expect(screen.getByText(/tasks merged today/)).toBeInTheDocument();
    expect(screen.getByText(/Busiest hour: 08:00/)).toBeInTheDocument();
    expect(screen.getByText(/spent each hour/)).toBeInTheDocument();
  });

  it('writes the sentence of the other ranges', () => {
    const { period } = overviewView();
    render(<PeriodChart period={period} range="30d" />);
    expect(screen.getByText(/tasks merged in the last 30 days/)).toBeInTheDocument();
  });

  it('names no busiest bucket when nothing was spent', () => {
    render(<PeriodChart period={{ ...overviewView().period, busiest: null }} range="week" />);
    expect(screen.queryByText(/Busiest/)).toBeNull();
  });

  it('shows a placeholder while the data comes', () => {
    render(<PeriodChart period={undefined} range={undefined} />);
    expect(screen.getByTestId('period-chart-placeholder')).toBeInTheDocument();
  });
});
