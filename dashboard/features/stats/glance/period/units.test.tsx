import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { Units } from './units';

describe('Units', () => {
  it('shows the tasks and the epics, each figure beside its words', () => {
    render(<Units units={overviewView().units} />);
    const tasks = screen.getByRole('group', { name: 'Tasks merged' });
    expect(within(tasks).getByText('19 tasks merged')).toBeInTheDocument();
    expect(within(tasks).getByText('Average cost').nextSibling).toHaveTextContent('$2.90');
    expect(within(tasks).getByText('Median cost').nextSibling).toHaveTextContent('$2.20');
    expect(within(tasks).getByText('Median time').nextSibling).toHaveTextContent('40m 0s');
    const epics = screen.getByRole('group', { name: 'Epics merged' });
    expect(within(epics).getByText('3 epics merged, about 4 tasks inside')).toBeInTheDocument();
    expect(within(epics).getByText('Average cost with all its tasks').nextSibling).toHaveTextContent('$17.50');
    expect(within(epics).getByText('Median cost').nextSibling).toHaveTextContent('$15.80');
    expect(within(epics).getByText('Median time').nextSibling).toHaveTextContent('6h 00m');
  });

  it('shows placeholders while the data comes', () => {
    render(<Units units={undefined} />);
    expect(screen.getAllByTestId('units-placeholder')).toHaveLength(2);
  });
});
