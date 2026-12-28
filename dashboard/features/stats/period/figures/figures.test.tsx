import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StatsFigure, StatsPage } from '@contract/views/stats';
import { STATS_PAGE_1_DAY, STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { Figures } from './figures';
import { RangeBar } from './range-bar';

describe('RangeBar', () => {
  it('reads the dates and what orange means for 30 days', () => {
    render(<RangeBar range="30d" from="2026-11-28" to="2026-12-27" compared onRange={vi.fn()} />);

    expect(screen.getByText('28 Nov – 27 Dec. Orange: worse than the previous 30 days.')).toBeInTheDocument();
  });

  it('reads yesterday as the period before for 1 day', () => {
    render(<RangeBar range="1d" from="2026-12-27" to="2026-12-27" compared onRange={vi.fn()} />);

    expect(
      screen.getByText('Today, 27 Dec, by hour, next to the whole of yesterday. Orange: worse than yesterday.'),
    ).toBeInTheDocument();
  });

  it('shows only the dates when the period before is not compared', () => {
    render(<RangeBar range="30d" from="2026-11-28" to="2026-12-27" compared={false} onRange={vi.fn()} />);

    expect(screen.getByText('28 Nov – 27 Dec.')).toBeInTheDocument();
    expect(screen.queryByText(/Orange/)).toBeNull();
  });

  it('shows only the dates for All time', () => {
    render(<RangeBar range="all" from="2026-06-01" to="2026-12-27" compared={false} onRange={vi.fn()} />);

    expect(screen.getByText('1 Jun – 27 Dec.')).toBeInTheDocument();
    expect(screen.queryByText(/Orange/)).toBeNull();
  });

  it('presses the chosen range and reports a click on another one', () => {
    const onRange = vi.fn();
    render(<RangeBar range="30d" from="2026-11-28" to="2026-12-27" compared onRange={onRange} />);

    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    expect(onRange).toHaveBeenCalledWith('7d');
  });

  it('reports nothing when the chosen range is clicked again', () => {
    const onRange = vi.fn();
    render(<RangeBar range="30d" from="2026-11-28" to="2026-12-27" compared onRange={onRange} />);

    fireEvent.click(screen.getByRole('button', { name: '30 days' }));
    expect(onRange).not.toHaveBeenCalled();
  });
});

const TILE_LABELS: Record<StatsFigure, string> = {
  spent: 'Spent',
  tasks: 'Tasks done',
  epics: 'Epics done',
  'task-cost': 'Cost of a task',
  'task-time': 'Time of a task',
  'first-try': 'Done at first try',
  stalls: 'Server stalls',
};

function tile(figure: StatsFigure): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(TILE_LABELS[figure]) });
}

function isWorse(figure: StatsFigure): boolean {
  return tile(figure).querySelector('[data-worse="true"]') !== null;
}

function renderFigures(
  page: StatsPage,
  overrides: { range?: StatsPage['range']; compared?: boolean; selected?: StatsFigure; onSelect?: () => void } = {},
) {
  return render(
    <Figures
      figures={page.figures}
      buckets={page.buckets}
      range={overrides.range ?? page.range}
      compared={overrides.compared ?? page.compared}
      selected={overrides.selected ?? 'spent'}
      onSelect={overrides.onSelect ?? vi.fn()}
    />,
  );
}

describe('Figures', () => {
  it('shows the seven labels with their formatted values of the 30-day picture', () => {
    renderFigures(STATS_PAGE_30_DAYS);

    expect(tile('spent')).toHaveTextContent('$7,942');
    expect(tile('tasks')).toHaveTextContent('755');
    expect(tile('epics')).toHaveTextContent('52');
    expect(tile('task-cost')).toHaveTextContent('$4.65');
    expect(tile('task-time')).toHaveTextContent('1 h 12 min');
    expect(tile('first-try')).toHaveTextContent('34%');
    expect(tile('stalls')).toHaveTextContent('1,726');
  });

  it('marks only the figures that got worse', () => {
    renderFigures(STATS_PAGE_30_DAYS);

    expect(isWorse('task-cost')).toBe(true);
    expect(isWorse('task-time')).toBe(true);
    expect(isWorse('stalls')).toBe(true);
    expect(isWorse('spent')).toBe(false);
    expect(isWorse('tasks')).toBe(false);
    expect(isWorse('epics')).toBe(false);
    expect(isWorse('first-try')).toBe(false);
  });

  it('marks a lower first-try share as worse', () => {
    const figures = { ...STATS_PAGE_30_DAYS.figures, 'first-try': { value: 0.2, previous: 0.29 } };
    renderFigures({ ...STATS_PAGE_30_DAYS, figures });

    expect(isWorse('first-try')).toBe(true);
    expect(tile('first-try')).toHaveTextContent('20%');
  });

  it('compares with yesterday for one day', () => {
    renderFigures(STATS_PAGE_1_DAY);

    expect(screen.getAllByText('yesterday')).toHaveLength(7);
    expect(screen.queryByText(/previous/)).toBeNull();
  });

  it('shows no comparison when it is not compared', () => {
    renderFigures(STATS_PAGE_30_DAYS, { compared: false });

    expect(screen.queryByText(/previous/)).toBeNull();
    expect(screen.queryByText('yesterday')).toBeNull();
    expect(isWorse('task-cost')).toBe(false);
  });

  it('shows a dash for a null value and never marks it', () => {
    const figures = { ...STATS_PAGE_30_DAYS.figures, 'task-cost': { value: null, previous: 3.16 } };
    renderFigures({ ...STATS_PAGE_30_DAYS, figures });

    expect(tile('task-cost')).toHaveTextContent('—');
    expect(isWorse('task-cost')).toBe(false);
  });

  it('reports a click on a figure and presses the chosen one', () => {
    const onSelect = vi.fn();
    const { unmount } = renderFigures(STATS_PAGE_30_DAYS, { onSelect });

    fireEvent.click(tile('task-time'));
    expect(onSelect).toHaveBeenCalledWith('task-time');
    unmount();

    renderFigures(STATS_PAGE_30_DAYS, { selected: 'task-time' });
    expect(tile('task-time')).toHaveAttribute('aria-pressed', 'true');
    expect(tile('spent')).toHaveAttribute('aria-pressed', 'false');
  });
});
