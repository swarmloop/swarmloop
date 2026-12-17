import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runBacklogTaskNow } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { TaskLine, type TaskLineProps } from './task-line';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  mergeBacklogTask: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
}));

const onView = vi.fn();
const working = { state: 'working' as const, stateReason: null, outcome: null };

function line(
  overrides: Parameters<typeof task>[0],
  others: Partial<Pick<TaskLineProps, 'place' | 'onDrop'>> & { before?: ReturnType<typeof task>[] } = {},
  owner = true,
): HTMLElement {
  const { before = [], ...props } = others;
  const shown = task(overrides);
  const view = backlogView({ tasks: [...before, shown] });
  render(
    <ul>
      <TaskLine view={view} task={shown} owner={owner} onView={onView} {...props} />
    </ul>,
  );
  return screen.getByRole('listitem');
}

beforeEach(() => {
  onView.mockReset();
  vi.mocked(runBacklogTaskNow).mockReset();
});

describe('TaskLine', () => {
  it('links the title to the run and shows slug, time and money with an empty toggle cell for a plain task', () => {
    const row = within(
      line({ key: 'run-1', runKey: 'run-1', run: working, step: 'implement', elapsedMs: 90_000, usd: 1.5 }),
    );

    expect(row.getByRole('link', { name: 'Pay by card' })).toHaveAttribute('href', '/runs/run-1');
    expect(row.getByText('pay-by-card')).toBeInTheDocument();
    expect(row.getByText('1m 30s')).toBeInTheDocument();
    expect(row.getByText('$1.50')).toBeInTheDocument();
    expect(row.getByTestId('toggle-cell')).toBeEmptyDOMElement();
    expect(row.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
  });

  it('draws the step bar with the current phase in blue for a running plain task, and none before it starts', () => {
    const row = within(line({ runKey: 'run-1', run: working, step: 'checks' }));
    const bar = row.getByRole('img', { name: /Steps/ });
    const colors = within(bar)
      .getAllByTestId('segment')
      .map((segment) => getComputedStyle(segment).backgroundColor);

    expect(colors).toHaveLength(3);
    expect(new Set(colors).size).toBe(3);
    expect(row.getByText('checks')).toHaveAttribute('data-current', 'true');
    expect(row.getByText('planning')).not.toHaveAttribute('data-current');
  });

  it('draws no step bar for a task that has not started', () => {
    line({ runKey: null, status: 'waiting' });

    expect(screen.queryByRole('img', { name: /Steps/ })).not.toBeInTheDocument();
  });

  it('shows Run now to the owner on an Up next row only, and starts the task', async () => {
    vi.mocked(runBacklogTaskNow).mockResolvedValue(backlogView());
    line({ status: 'waiting' }, { place: { group: 'tasks:M3', index: 0, count: 1 }, onDrop: vi.fn() });
    await userEvent.click(screen.getByRole('button', { name: 'Run now' }));

    expect(runBacklogTaskNow).toHaveBeenCalledWith('swarmloop', 'pay-by-card');
    expect(onView).toHaveBeenCalled();
  });

  it('shows no Run now to another user', () => {
    line({ status: 'waiting' }, { place: { group: 'tasks:M3', index: 0, count: 1 }, onDrop: vi.fn() }, false);

    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument();
  });

  it("says 'waits for <slug>' instead of Run now while a dependency is not merged", () => {
    const first = task({ slug: 'first', key: 'first-k', status: 'running', runKey: 'r' });
    line(
      { status: 'waiting', depends: ['first'] },
      { place: { group: 'tasks:M3', index: 1, count: 2 }, onDrop: vi.fn(), before: [first] },
    );

    expect(screen.getByText('waits for first')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument();
  });

  it('puts the drag handle on a task without a run only', () => {
    line({ runKey: 'run-1', run: working }, { place: { group: 'tasks:M3', index: 0, count: 1 }, onDrop: vi.fn() });

    expect(screen.queryByRole('button', { name: 'Move Pay by card' })).not.toBeInTheDocument();
  });

  it('keeps the task menu on a task without a run with Edit, Move to and Delete', async () => {
    line({ runKey: null, status: 'waiting' });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Pay by card' }));

    for (const name of ['Edit', 'Move to', 'Delete']) {
      expect(screen.getByRole('menuitem', { name })).toBeInTheDocument();
    }
  });

  it('keeps the task menu on a started task with Open run and Skip', async () => {
    line({ runKey: 'run-1', run: working });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Pay by card' }));

    expect(screen.getByRole('menuitem', { name: 'Open run' })).toHaveAttribute('href', '/runs/run-1');
    expect(screen.getByRole('menuitem', { name: 'Skip' })).toBeInTheDocument();
  });

  it('shows the Merge button to the owner on a green task that waits, and not to another user', () => {
    line({ runKey: 'run-1', waitsForOk: true });
    expect(screen.getByRole('button', { name: 'Merge' })).toBeInTheDocument();
  });

  it('shows no Merge button to another user', () => {
    line({ runKey: 'run-1', waitsForOk: true }, {}, false);
    expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  });

  it("puts an epic's time and money on the title's line, with its subtask bar under that line", () => {
    const row = within(
      line({
        runKey: 'run-1',
        run: working,
        elapsedMs: 90_000,
        usd: 1.5,
        subtaskCounts: { merged: 1, running: 1, waiting: 1, total: 3 },
      }),
    );
    const titleLine = row.getByRole('link', { name: 'Pay by card' }).parentElement!.parentElement!;

    expect(within(titleLine).getByText('1m 30s')).toBeInTheDocument();
    expect(within(titleLine).getByText('$1.50')).toBeInTheDocument();
    expect(within(titleLine).getByText('3 subtasks · 1 merged')).toBeInTheDocument();
    expect(within(titleLine).queryByRole('img', { name: /Subtasks/ })).not.toBeInTheDocument();
    expect(row.getByRole('img', { name: /Subtasks/ })).toBeInTheDocument();
  });
});
