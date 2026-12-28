import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { STATS_PAGE_1_DAY, STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { RunsCard } from './runs-card';
import { TasksAndEpics } from './tasks-and-epics';

/** The value of one row of the tasks and epics table: its cells after the label, tasks then epics. */
function rowOf(label: string): string[] {
  const row = within(screen.getByRole('region', { name: 'Tasks and epics' })).getByRole('row', {
    name: new RegExp(`^${label}`),
  });
  return within(row)
    .getAllByRole('cell')
    .slice(1)
    .map((cell) => cell.textContent ?? '');
}

describe('TasksAndEpics and RunsCard', () => {
  it('shows the tasks and epics of the 30 days, with their costs, times and returns', () => {
    render(
      <>
        <TasksAndEpics tasks={STATS_PAGE_30_DAYS.tasks} epics={STATS_PAGE_30_DAYS.epics} />
        <RunsCard runs={STATS_PAGE_30_DAYS.runs} />
      </>,
    );

    expect(rowOf('Finished')).toEqual(['755', '52']);
    expect(rowOf('Failed')).toEqual(['0', '0']);
    expect(rowOf('Average cost')).toEqual(['$7.21', '$99.00']);
    expect(rowOf('Median cost')).toEqual(['$4.65', '$84.00']);
    expect(rowOf('Median time')).toEqual(['1 h 12 min', '11 h']);
    expect(rowOf('Came back')).toEqual(['502', '51']);
    expect(rowOf('Returns, median')).toEqual(['1', '15']);

    const runs = screen.getByRole('region', { name: 'Runs' });
    expect(within(runs).getByText('362')).toBeInTheDocument();
    expect(within(runs).getByText('355 done, 7 in progress, 0 failed')).toBeInTheDocument();
    expect(within(runs).getByRole('img', { name: 'Done 355, In progress 7, Failed 0' })).toBeInTheDocument();
    expect(within(runs).getByText('$22.37')).toBeInTheDocument();
    expect(within(runs).getByText('1 h 8 min')).toBeInTheDocument();
    expect(within(runs).getByText('877 h')).toBeInTheDocument();
    expect(within(runs).getByText('Stopped by a usage limit').nextElementSibling).toHaveTextContent('7');
  });

  it('shows a dash for each epic figure the 1-day period has no value for', () => {
    render(
      <>
        <TasksAndEpics tasks={STATS_PAGE_1_DAY.tasks} epics={STATS_PAGE_1_DAY.epics} />
        <RunsCard runs={STATS_PAGE_1_DAY.runs} />
      </>,
    );

    expect(rowOf('Average cost')).toEqual(['$3.73', '–']);
    expect(rowOf('Median time')).toEqual(['23 min', '–']);
    expect(rowOf('Returns, median')).toEqual(['0', '–']);
    expect(screen.getAllByText('–')).toHaveLength(4);
    expect(within(screen.getByRole('region', { name: 'Runs' })).getByText('$9.56')).toBeInTheDocument();
  });
});
