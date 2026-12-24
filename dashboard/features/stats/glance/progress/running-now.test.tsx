import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { mediaWidth } from '../../../../test/environment/viewport';
import { RunningNow } from './running-now';

mediaWidth(390);

describe('RunningNow', () => {
  beforeEach(() => {
    // The fixture times lie on this day: the clock stands before them, so their `done about` times are still ahead.
    vi.useFakeTimers({ now: Date.parse('2026-01-07T08:00:00.000Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('shows an epic with its tasks and own spend, and a task with its kind and spend', () => {
    render(<RunningNow running={overviewView().running} />);
    const epic = screen.getByText('Rebuild the cart').closest('div') as HTMLElement;
    expect(within(epic).getByText('shop-10 · Epic · 3 tasks')).toBeInTheDocument();
    expect(within(epic).getByText(/^Started /)).toHaveTextContent(/done about \d\d:\d\d/);
    expect(within(epic).getByText(/Spent so far/)).toHaveTextContent('Spent so far $14.20');
    expect(within(epic).getByText(/Cart page/)).toHaveTextContent('Cart page · Reviewing · $5.10');
    expect(within(epic).getByText(/Waits for shop-10-2/)).toHaveTextContent('no estimate yet');
    expect(within(epic).getByText(/Epic itself/)).toHaveTextContent('$2.10');
    expect(screen.getByText('shop-11 · Task')).toBeInTheDocument();
    expect(screen.getByText('Fix the tax rounding').closest('a')).toHaveAttribute('href', '/runs/shop-11');
  });

  it('says a run takes longer than usual in place of a time, for the run and for a task', () => {
    const { runs, more } = overviewView().running;
    const [epic, ...rest] = runs;
    const tasks = epic.tasks.map((task) => (task.key === 'shop-10-2' ? { ...task, takesLonger: true } : task));
    render(<RunningNow running={{ runs: [{ ...epic, takesLonger: true, tasks }, ...rest], more }} />);
    const card = screen.getByText('Rebuild the cart').closest('div') as HTMLElement;
    expect(within(card).getByText(/^Started /)).toHaveTextContent('takes longer than usual');
    expect(within(card).getByText(/Cart page/)).toHaveTextContent('takes longer than usual');
    expect(within(card).getByText(/Cart totals/)).toHaveTextContent(/done about \d\d:\d\d/);
  });

  it('says a run past its estimated end takes longer than usual', () => {
    const { runs, more } = overviewView().running;
    const [epic, ...rest] = runs;
    render(<RunningNow running={{ runs: [{ ...epic, etaAt: '2026-01-07T07:00:00.000Z' }, ...rest], more }} />);
    const card = screen.getByText('Rebuild the cart').closest('div') as HTMLElement;
    expect(within(card).getByText(/^Started /)).toHaveTextContent('takes longer than usual');
    expect(within(card).getByText(/^Started /)).not.toHaveTextContent('done about');
    expect(within(card).getByText(/Cart totals/)).toHaveTextContent(/done about \d\d:\d\d/);
  });

  it('links `and N more` to the run list with a touch target of 40 px on a phone', () => {
    render(<RunningNow running={overviewView().running} />);
    const more = screen.getByRole('link', { name: 'and 2 more' });
    expect(more).toHaveAttribute('href', '/');
    expect(more).toHaveStyle({ minHeight: '40px' });
    expect(screen.getByText('Fix the tax rounding').closest('a')).toHaveStyle({ minHeight: '40px' });
  });

  it('says so when nothing runs and hides the link without more runs', () => {
    render(<RunningNow running={{ runs: [], more: 0 }} />);
    expect(screen.getByText('Nothing running')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows placeholders while the data comes', () => {
    render(<RunningNow running={undefined} />);
    expect(screen.getAllByTestId('running-now-placeholder')).toHaveLength(3);
  });
});
