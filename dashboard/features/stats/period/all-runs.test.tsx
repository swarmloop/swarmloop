import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { StatsRows } from '@contract/views/stats';
import { STATS_ROWS } from '../../../test/fixtures/stats-page-fixtures';
import { runPath } from '../../../lib/view-paths';
import { AllRuns, type AllRunsProps } from './all-runs';

const [FIRST] = STATS_ROWS.rows;

/** `count` runs of the fixture's first run, each with its own key and title. */
function rowsOf(count: number): StatsRows {
  return {
    total: count,
    rows: Array.from({ length: count }, (_, index) => ({ ...FIRST, key: `run-${index}`, title: `Run ${index}` })),
  };
}

function renderRuns(overrides: Partial<AllRunsProps> = {}) {
  const props: AllRunsProps = {
    rows: rowsOf(12),
    unit: 'day',
    sort: 'cost',
    order: 'desc',
    all: false,
    picked: null,
    onSort: vi.fn(),
    onShowAll: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(<AllRuns {...props} />);
  return props;
}

describe('AllRuns', () => {
  it('shows ten runs, and every run once the person asks for all of them', async () => {
    const { onShowAll } = renderRuns();

    expect(screen.getAllByRole('row')).toHaveLength(11);
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Show all 12 runs' }));

    expect(onShowAll).toHaveBeenCalledWith(true);
  });

  it('shows all the runs and offers to show fewer', () => {
    renderRuns({ all: true });

    expect(screen.getAllByRole('row')).toHaveLength(13);
    expect(screen.getByRole('button', { name: 'Show fewer' })).toBeInTheDocument();
  });

  it('reports the sort and order of a header click: descending first, then ascending on the active one', async () => {
    const { onSort } = renderRuns({ sort: 'cost', order: 'desc' });
    const user = userEvent.setup({ delay: null });

    await user.click(screen.getByRole('button', { name: 'Cost' }));
    expect(onSort).toHaveBeenLastCalledWith('cost', 'asc');

    await user.click(screen.getByRole('button', { name: 'Time' }));
    expect(onSort).toHaveBeenLastCalledWith('time', 'desc');
  });

  it('opens a run when its row is clicked', async () => {
    renderRuns({ rows: rowsOf(2) });

    await userEvent.setup({ delay: null }).click(screen.getByText('Run 1'));

    expect(window.location.pathname).toBe(runPath('run-1'));
  });

  it('shows the state in words under the title of a run that is not done', () => {
    const [, second] = rowsOf(2).rows;
    renderRuns({
      rows: {
        total: 4,
        rows: [
          { ...FIRST, key: 'run-a', title: 'Waiting run', status: 'waiting' },
          { ...FIRST, key: 'run-b', title: 'Failing run', status: 'failed' },
          { ...second, key: 'run-c', title: 'Working run', status: 'running' },
          { ...second, key: 'run-d', title: 'Stopped run', status: 'stopped' },
        ],
      },
    });

    expect(within(screen.getByRole('row', { name: /Waiting run/ })).getByText('Waiting')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /Failing run/ })).getByText('Failed')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /Working run/ })).getByText('Working')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /Stopped run/ })).getByText('Stopped')).toBeInTheDocument();
    expect(screen.queryByText('done')).not.toBeInTheDocument();
  });

  it('shows the tasks of a picked day with its sort, and goes back to all runs', async () => {
    const onBack = vi.fn();
    const { onSort } = renderRuns({
      picked: { key: '2026-12-27', unit: 'tasks' },
      sort: 'started',
      order: 'asc',
      onBack,
    });

    expect(screen.getByRole('region', { name: 'Tasks started Sun, Dec 27' })).toBeInTheDocument();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: 'Started' }));
    expect(onSort).toHaveBeenLastCalledWith('started', 'desc');

    await user.click(screen.getByRole('button', { name: 'Back to all runs' }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('says what is empty for a picked hour, and that no run started in the period otherwise', () => {
    const empty: StatsRows = { total: 0, rows: [] };
    const { unmount } = render(
      <AllRuns
        rows={empty}
        unit="hour"
        sort="cost"
        order="desc"
        all={false}
        picked={{ key: '03', unit: 'epics' }}
        onSort={vi.fn()}
        onShowAll={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByRole('region', { name: 'Epics started at 03:00' })).toBeInTheDocument();
    expect(screen.getByText('No epic started then.')).toBeInTheDocument();
    unmount();

    renderRuns({ rows: empty });
    expect(screen.getByText('No run started in this period.')).toBeInTheDocument();
  });
});
