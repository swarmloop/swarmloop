import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StatsFigure, StatsPage } from '@contract/views/stats';
import { STATS_PAGE_1_DAY, STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { FigureChart } from './figure-chart';

function renderChart(
  figure: StatsFigure,
  page: StatsPage,
  overrides: { selected?: string | null; onSelect?: (key: string | null) => void; buckets?: StatsPage['buckets'] } = {},
) {
  return render(
    <FigureChart
      figure={figure}
      buckets={overrides.buckets ?? page.buckets}
      unit={page.unit}
      value={page.figures[figure].value}
      selected={overrides.selected ?? null}
      onSelect={overrides.onSelect ?? vi.fn()}
    />,
  );
}

describe('FigureChart', () => {
  it('titles spent by day, with its highest day and caption', () => {
    renderChart('spent', STATS_PAGE_30_DAYS);

    expect(screen.getByText('Spent by day')).toBeInTheDocument();
    expect(screen.getByText('Highest on 24 Dec: $857')).toBeInTheDocument();
    expect(screen.getByText('Every model call of the day, epics and the planner included.')).toBeInTheDocument();
  });

  it('titles task time by hour, with its highest hour and the dashed line of the period', () => {
    renderChart('task-time', STATS_PAGE_1_DAY);

    expect(screen.getByText('Time of a task by hour')).toBeInTheDocument();
    expect(screen.getByText('Highest at 01:00: 37 min')).toBeInTheDocument();
    expect(screen.getByText(/The dashed line is the median of the whole period, 23 min\./)).toBeInTheDocument();
  });

  it.each(['task-cost', 'task-time', 'first-try'] as const)('draws the period line for %s', (figure) => {
    renderChart(figure, STATS_PAGE_30_DAYS);

    expect(screen.getByTestId('period-line')).toBeInTheDocument();
  });

  it.each(['spent', 'tasks', 'epics', 'stalls'] as const)('draws no period line for %s', (figure) => {
    renderChart(figure, STATS_PAGE_30_DAYS);

    expect(screen.queryByTestId('period-line')).toBeNull();
  });

  it('shows the empty text when no bucket is above zero', () => {
    const buckets = { ...STATS_PAGE_30_DAYS.buckets, spent: STATS_PAGE_30_DAYS.buckets.spent.map(() => 0) };
    renderChart('spent', STATS_PAGE_30_DAYS, { buckets });

    expect(screen.getByText('Nothing to show for this period.')).toBeInTheDocument();
    expect(screen.queryByText(/Highest/)).toBeNull();
  });

  describe('picking a bar', () => {
    const KEY = '2026-12-24';

    it.each(['tasks', 'epics', 'task-cost', 'task-time', 'first-try'] as const)(
      'gives %s bars the button role',
      (figure) => {
        renderChart(figure, STATS_PAGE_30_DAYS);

        expect(screen.getByTestId(`bar-${KEY}`)).toHaveAttribute('role', 'button');
      },
    );

    it.each(['spent', 'stalls'] as const)('gives %s bars no button', (figure) => {
      renderChart(figure, STATS_PAGE_30_DAYS);

      expect(screen.getByTestId(`bar-${KEY}`)).toHaveAttribute('role', 'img');
      expect(screen.getByTestId(`bar-${KEY}`)).not.toHaveAttribute('aria-pressed');
    });

    it('reports the key of a click, Enter and Space on a tasks bar', () => {
      const onSelect = vi.fn();
      renderChart('tasks', STATS_PAGE_30_DAYS, { onSelect });
      const bar = screen.getByTestId(`bar-${KEY}`);

      fireEvent.click(bar);
      fireEvent.keyDown(bar, { key: 'Enter' });
      fireEvent.keyDown(bar, { key: ' ' });

      expect(onSelect).toHaveBeenNthCalledWith(1, KEY);
      expect(onSelect).toHaveBeenNthCalledWith(2, KEY);
      expect(onSelect).toHaveBeenNthCalledWith(3, KEY);
    });

    it('presses the picked bar and reports null when it is chosen again', () => {
      const onSelect = vi.fn();
      renderChart('tasks', STATS_PAGE_30_DAYS, { selected: KEY, onSelect });
      const bar = screen.getByTestId(`bar-${KEY}`);

      expect(bar).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(bar);
      expect(onSelect).toHaveBeenCalledWith(null);
    });

    it('reports nothing on a click of a spent bar', () => {
      const onSelect = vi.fn();
      renderChart('spent', STATS_PAGE_30_DAYS, { onSelect });

      fireEvent.click(screen.getByTestId(`bar-${KEY}`));
      expect(onSelect).not.toHaveBeenCalled();
    });
  });
});
