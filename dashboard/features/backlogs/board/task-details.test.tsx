import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { boardBacklog, boardTaskDetail } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { TaskExpansion } from './task-details';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogTask: vi.fn(), getBacklogSubtasks: vi.fn() }));

function open(slug: string): void {
  const view = boardBacklog();
  const task = view.tasks.find((item) => item.slug === slug)!;
  render(<TaskExpansion view={view} task={task} owner={false} onView={vi.fn()} onDone={vi.fn()} />, {
    wrapper: QueryWrapper,
  });
}

beforeEach(() => {
  vi.mocked(getBacklogTask)
    .mockReset()
    .mockImplementation((_name, slug) => Promise.resolve(boardTaskDetail(slug)));
});

describe('TaskDetails', () => {
  it('reads the description of the task once, when it opens', async () => {
    open('f121');

    expect(await screen.findByText('Add the card form.')).toBeInTheDocument();
    expect(getBacklogTask).toHaveBeenCalledWith('swarmloop', 'f121');
  });

  it('shows the first twelve lines of a long description until Show all', async () => {
    open('f124');

    expect(await screen.findByText('Line 12')).toBeInTheDocument();
    expect(screen.queryByText('Line 13')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByText('Line 14')).toBeInTheDocument();
  });
});
