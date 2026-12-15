import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { boardBacklog, boardTaskDetail, itemsPart, rowChanges } from '../../../test/fixtures/backlog-fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../../shell';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { TaskExpansion } from './task-details';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogTask: vi.fn(), getBacklogSubtasks: vi.fn() }));

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

function open(slug: string): void {
  const view = boardBacklog();
  const task = view.tasks.find((item) => item.slug === slug)!;
  render(<TaskExpansion view={view} task={task} owner={false} onView={vi.fn()} onDone={vi.fn()} />, {
    wrapper: Wrapper,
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

  it('shows the text an event carries for the task and reads nothing again', async () => {
    const view = boardBacklog();
    const task = view.tasks.find((item) => item.slug === 'f121')!;
    const shown = (next: typeof task) => (
      <TaskExpansion view={view} task={next} owner={false} onView={vi.fn()} onDone={vi.fn()} />
    );
    const { rerender } = render(shown(task), { wrapper: Wrapper });
    await screen.findByText('Add the card form.');

    const changed = { ...task, revision: task.revision + 1 };
    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        items: itemsPart({
          tasks: rowChanges([changed], (row) => row.slug),
          descriptions: [{ slug: 'f121', revision: changed.revision, description: 'Add the card and cash form.' }],
        }),
      }),
    );
    rerender(shown(changed));

    expect(await screen.findByText('Add the card and cash form.')).toBeInTheDocument();
    expect(getBacklogTask).toHaveBeenCalledTimes(1);
  });
});
