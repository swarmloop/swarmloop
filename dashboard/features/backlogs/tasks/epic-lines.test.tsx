import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { task } from '../../../test/fixtures/backlog-fixtures';
import { EpicSubtasks, EpicSummary } from './epic-lines';

const subtask = (
  title: string,
  state: 'working' | 'done' | 'waiting',
  runKey: string,
): ReturnType<typeof task>['subtasks'][number] => ({
  title,
  state,
  step: null,
  runKey,
  usd: 0.5,
  elapsedMs: 1000,
});

const epic = (overrides: Parameters<typeof task>[0] = {}): ReturnType<typeof task> =>
  task({
    subtaskCounts: { merged: 2, running: 1, waiting: 1, total: 4 },
    subtasks: [
      subtask('Done one', 'done', 'run-d1'),
      subtask('Doing it', 'working', 'run-w1'),
      subtask('Done two', 'done', 'run-d2'),
      subtask('Later', 'waiting', 'run-l1'),
    ],
    ...overrides,
  });

describe('EpicSummary', () => {
  it("says 'N subtasks · M merged' as plain text and draws the subtask bar", () => {
    render(<EpicSummary task={epic()} />);

    expect(screen.getByText('4 subtasks · 2 merged')).toBeInTheDocument();
    const bar = screen.getByRole('img', { name: /Subtasks/ });
    expect(within(bar).getAllByTestId('segment')).toHaveLength(3);
  });

  it('draws no bar on a merged epic', () => {
    render(<EpicSummary task={epic({ status: 'merged' })} />);

    expect(screen.getByText('4 subtasks · 2 merged')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('draws nothing for a task that has not split', () => {
    const { container } = render(<EpicSummary task={task()} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('EpicSubtasks', () => {
  it("lists the open subtasks first, then '✓ N merged' which opens the merged ones", async () => {
    render(<EpicSubtasks task={epic()} />);

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Doing it', 'Later']);
    expect(screen.queryByText('Done one')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '✓ 2 merged' }));

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Doing it',
      'Later',
      'Done one',
      'Done two',
    ]);
  });

  it('links each line to its run and shows its money', () => {
    render(<EpicSubtasks task={epic()} />);

    expect(screen.getByRole('link', { name: 'Doing it' })).toHaveAttribute('href', '/runs/run-w1');
    expect(screen.getAllByText('$0.50')).toHaveLength(2);
  });
});
