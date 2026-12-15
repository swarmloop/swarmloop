import type { ReactElement, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addBacklogTasks,
  changeBacklogTask,
  moveBacklogMilestone,
  getBacklogSubtasks,
  getBacklogTask,
} from '../../../lib/endpoints/backlog-endpoints';
import { uploadFile } from '../../../lib/endpoints/endpoints';
import {
  backlogView,
  boardBacklog,
  milestone,
  task,
  boardSubtaskLines,
  boardTaskDetail,
} from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../../shell';

import { BoardTable } from './table';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

/** An opened epic task loads its subtask lines once and applies the live events, so it needs the live store. */
function Wrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  getBacklogTask: vi.fn(),
  getBacklogSubtasks: vi.fn(),
  addBacklogTasks: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  moveBacklogMilestone: vi.fn(),
  mergeBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
  runMilestone: vi.fn(),
  acceptMilestone: vi.fn(),
}));
vi.mock('../../../lib/endpoints/endpoints', () => ({ uploadFile: vi.fn() }));

const answer = backlogView({ name: 'answer' });
const onView = vi.fn();

function board(view = boardBacklog(), owner = true): void {
  render(<BoardTable view={view} owner={owner} onView={onView} />, { wrapper: Wrapper });
}

function rowOf(slug: string): HTMLElement {
  return screen.getByText(`Task ${slug}`).closest('li') as HTMLElement;
}

/** Drags the handle named `label` and lifts the pointer over `over`. */
function dragOnto(label: string, over: HTMLElement): void {
  document.elementFromPoint = vi.fn(() => over);
  const handle = screen.getByRole('button', { name: `Move ${label}` });
  fireEvent.pointerDown(handle, { pointerId: 1 });
  fireEvent.pointerUp(handle, { pointerId: 1 });
}

async function keyboardMove(user: ReturnType<typeof userEvent.setup>, label: string, key: string): Promise<void> {
  screen.getByRole('button', { name: `Move ${label}` }).focus();
  await user.keyboard(` {${key}} `);
}

beforeEach(() => {
  onView.mockReset();
  vi.mocked(getBacklogTask).mockImplementation((_name, slug) => Promise.resolve(boardTaskDetail(slug)));
  vi.mocked(getBacklogSubtasks).mockResolvedValue(boardSubtaskLines());
  vi.mocked(changeBacklogTask).mockReset().mockResolvedValue(answer);
  vi.mocked(moveBacklogMilestone).mockReset().mockResolvedValue(answer);
  vi.mocked(addBacklogTasks).mockReset().mockResolvedValue(answer);
  vi.mocked(uploadFile).mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe('BoardTable groups', () => {
  it("shows M1's five tasks under its header with 0/5 tasks", () => {
    board();

    const group = within(screen.getByRole('region', { name: 'M1 · Board' }));
    expect(group.getByRole('button', { name: 'M1 · Board' })).toBeInTheDocument();
    expect(group.getByText('0/5 tasks')).toBeInTheDocument();
    expect(group.getAllByRole('listitem')).toHaveLength(5);
  });

  it('lists active, queued, proposed and accepted groups, then the backlog items, with the accepted one folded', () => {
    board();

    const names = screen.getAllByRole('button', { name: /^(M\d · |Backlog items)/ }).map((item) => item.textContent);
    expect(names).toEqual(['M1 · Board', 'M2 · Queue', 'M3 · Ideas', 'M4 · Setup', 'Backlog items (1)']);
    expect(screen.getByRole('button', { name: 'M4 · Setup' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Task f132')).not.toBeInTheDocument();
    expect(screen.getByText('Task f133')).toBeInTheDocument();
  });

  it('folds a group on a click on its header and opens it again', async () => {
    board();

    await userEvent.click(screen.getByRole('button', { name: 'M2 · Queue' }));
    expect(screen.queryByText('Task f130')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'M4 · Setup' }));
    expect(screen.getByText('Task f132')).toBeInTheDocument();
  });

  it('shows the order number of a task in its group and the tasks by position', () => {
    const view = boardBacklog();
    view.tasks = view.tasks.map((item) =>
      item.slug === 'f95' ? { ...item, position: 9 } : item.slug === 'f124' ? { ...item, position: 0 } : item,
    );
    board(view);

    const slugs = within(screen.getAllByRole('list')[0])
      .getAllByRole('listitem')
      .map((item) => item.textContent?.match(/f\d+/)?.[0]);
    expect(slugs.slice(0, 2)).toEqual(['f124', 'f121']);
    expect(slugs.at(-1)).toBe('f95');
  });

  it('adds a task into the milestone of its group, and a backlog item into the last group', async () => {
    board();

    await userEvent.click(screen.getAllByRole('button', { name: '+ Task' })[0]);
    await userEvent.click(screen.getByLabelText('Title'));
    await userEvent.paste('Fresh');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [expect.objectContaining({ milestone: 1 })]);
    expect(screen.getAllByRole('button', { name: '+ Task' })).toHaveLength(4);
  });
});

describe('BoardTable task rows', () => {
  it('shows what a task depends on', () => {
    board();

    expect(
      within(within(rowOf('f121')).getByRole('group', { name: 'Depends on' })).getByText('f95'),
    ).toBeInTheDocument();
  });

  it("links a task's title to its run from the moment it exists", () => {
    board();

    expect(screen.getByRole('link', { name: 'Task f121' })).toHaveAttribute('href', '/runs/run-f121');
  });

  it('opens a split task to its subtasks', async () => {
    board();
    expect(screen.queryByText('Write the header')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f122' }));

    const subtasks = within(screen.getByRole('list', { name: 'Subtasks of Task f122' }));
    expect(subtasks.getByRole('link', { name: 'Write the header' })).toHaveAttribute('href', '/runs/run-f122-a');
    expect(subtasks.getByText('Write the rows')).toBeInTheDocument();
    expect(subtasks.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
  });

  it('opens an unsplit task to its first 12 lines with Show all, and the editor', async () => {
    board();

    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f124' }));

    expect(screen.getByText('Line 12')).toBeInTheDocument();
    expect(screen.queryByText('Line 13')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('Task f124');
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByText('Line 14')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
  });

  it('closes the details when the editor is cancelled', async () => {
    board();
    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f124' }));

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
  });
});

describe('BoardTable drops', () => {
  it('moves a task by keyboard and sends its position, milestone and revision', async () => {
    board();

    await keyboardMove(userEvent.setup(), 'Task f124', 'ArrowUp');

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'f124', {
      position: 3,
      milestone: 1,
      expectedRevision: 0,
    });
    await waitFor(() => expect(onView).toHaveBeenCalledWith(answer));
  });

  it('moves a task into another group by a pointer drop and sends that milestone', async () => {
    board();

    dragOnto('Task f124', rowOf('f130'));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'f124', {
      position: 0,
      milestone: 2,
      expectedRevision: 0,
    });
    await waitFor(() => expect(onView).toHaveBeenCalledWith(answer));
  });

  it('drops a task into a group with no tasks and into the backlog items', () => {
    const view = boardBacklog();
    view.tasks = view.tasks.filter((item) => item.slug !== 'f131');
    board(view);

    dragOnto(
      'Task f124',
      within(screen.getByRole('region', { name: 'M3 · Ideas' }))
        .getByText('No tasks')
        .closest('li')!,
    );
    expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'f124', expect.objectContaining({ milestone: 3 }));
    dragOnto('Task f124', rowOf('f133'));
    expect(changeBacklogTask).toHaveBeenLastCalledWith(
      'swarmloop',
      'f124',
      expect.objectContaining({ milestone: null, position: 0 }),
    );
  });

  it('shows the refusal of a drop above a dependency as one line under the table', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('f121 waits for f95: it stays below it'));
    board();

    await keyboardMove(userEvent.setup(), 'Task f121', 'ArrowUp');

    expect(await screen.findByRole('alert')).toHaveTextContent('f121 waits for f95: it stays below it');
    expect(screen.queryByText('The move was refused.')).not.toBeInTheDocument();
  });

  it('clears the refusal at the next drop that works', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValueOnce(new Error('Not allowed'));
    board();
    const user = userEvent.setup();

    await keyboardMove(user, 'Task f121', 'ArrowUp');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed');
    await keyboardMove(user, 'Task f124', 'ArrowUp');

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('moves a queued milestone by its handle with the number it follows', async () => {
    const view = boardBacklog();
    view.milestones.push(milestone({ number: 5, title: 'Later', status: 'queued', queuedAfter: 2 }));
    board(view);

    await keyboardMove(userEvent.setup(), 'M5 · Later', 'ArrowUp');

    expect(moveBacklogMilestone).toHaveBeenCalledWith('swarmloop', 5, null);
    expect(changeBacklogTask).not.toHaveBeenCalled();
  });

  it('puts a milestone after the one it was dropped below', async () => {
    const view = boardBacklog();
    view.milestones.push(milestone({ number: 5, title: 'Later', status: 'queued', queuedAfter: 2 }));
    board(view);

    await keyboardMove(userEvent.setup(), 'M2 · Queue', 'ArrowDown');

    expect(moveBacklogMilestone).toHaveBeenCalledWith('swarmloop', 2, 5);
  });

  it('gives a milestone no handle while it is active or accepted', () => {
    board();

    expect(screen.queryByRole('button', { name: 'Move M1 · Board' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move M2 · Queue' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move M3 · Ideas' })).toBeInTheDocument();
  });

  it('ignores a task dropped on a milestone handle and a milestone dropped on a task', () => {
    board();

    dragOnto(
      'Task f124',
      screen.getByRole('button', { name: 'M2 · Queue' }).closest('[data-drag-group]') as HTMLElement,
    );
    dragOnto('M2 · Queue', rowOf('f121'));

    expect(changeBacklogTask).not.toHaveBeenCalled();
    expect(moveBacklogMilestone).not.toHaveBeenCalled();
  });

  it('makes only a task without a run draggable', () => {
    board();

    expect(screen.getByRole('button', { name: 'Move Task f121' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move Task f95' })).not.toBeInTheDocument();
  });
});

describe('BoardTable task files', () => {
  const sketch = { id: 'sketch.png', name: 'sketch.png', size: 3, path: '/files/f124/attachments/sketch.png' };
  const brief = { id: 'brief.pdf', name: 'brief.pdf', size: 3, path: '/files/f124/attachments/brief.pdf' };

  async function withFiles(attachments = [sketch, brief], owner = true): Promise<void> {
    const view = boardBacklog();
    view.tasks = view.tasks.map((item) => (item.slug === 'f124' ? { ...item, attachments } : item));
    board(view, owner);
    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f124' }));
  }

  it("shows the task's pictures and files", async () => {
    await withFiles();

    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'brief.pdf' })).toHaveAttribute(
      'href',
      '/swarmloop-api/files/f124/attachments/brief.pdf',
    );
  });

  it('removes a file by sending the ids the task keeps', async () => {
    await withFiles();

    await userEvent.click(screen.getByRole('button', { name: 'Remove sketch.png' }));

    await waitFor(() => expect(onView).toHaveBeenCalled());
    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'f124', { attachments: ['brief.pdf'] });
  });

  it('adds an uploaded file to the ids the task already has', async () => {
    vi.mocked(uploadFile).mockResolvedValue({ id: 'u1', name: 'new.png', size: 3 });
    await withFiles([sketch]);

    fireEvent.change(within(rowOf('f124')).getByLabelText('Add files'), {
      target: { files: [new File(['abc'], 'new.png')] },
    });

    await waitFor(() =>
      expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'f124', { attachments: ['sketch.png', 'u1'] }),
    );
  });

  it('says in words why a change was refused', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task has started'));
    await withFiles([sketch]);

    await userEvent.click(screen.getByRole('button', { name: 'Remove sketch.png' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The task has started');
  });

  it('shows no controls to someone who is not the owner, nor once the task has a run', async () => {
    await withFiles([sketch], false);
    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Add files')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove sketch.png' })).not.toBeInTheDocument();
  });

  it('shows no file controls on a task that has a run', async () => {
    const view = backlogView({
      tasks: [task({ slug: 'f1', runKey: 'run-1', attachments: [sketch] })],
    });
    board(view);

    await userEvent.click(screen.getByRole('button', { name: /^Show details of/ }));

    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Add files')).not.toBeInTheDocument();
  });
});
