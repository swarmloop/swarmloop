import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addBacklogTasks,
  changeBacklogTask,
  deleteBacklogTask,
  getBacklogTask,
  getBacklogTaskNames,
  mergeBacklogTask,
  runBacklogTaskNow,
  skipBacklogTask,
} from '../../../lib/endpoints/backlog-endpoints';
import { uploadFile } from '../../../lib/endpoints/endpoints';
import {
  backlogView,
  itemsPart,
  milestone,
  task,
  taskDetail,
  taskNamesOf,
} from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { TaskSections } from '../tasks/task-sections';
import { TaskEditorDialog } from './task-editor';
import { TaskEditorForm } from './task-editor-form';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  addBacklogTasks: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  getBacklogTask: vi.fn(),
  getBacklogTaskNames: vi.fn(),
  skipBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  mergeBacklogTask: vi.fn(),
  runBacklog: vi.fn(),
  runMilestone: vi.fn(),
}));

vi.mock('../../../lib/endpoints/endpoints', () => ({ uploadFile: vi.fn() }));

let user: UserEvent;

const answer = itemsPart({ lastDecisionId: 7 });
const view = backlogView({
  repositories: ['shop', 'api'],
  milestones: [
    milestone(),
    milestone({ number: 4, title: 'Search', status: 'queued' }),
    milestone({ number: 2, title: 'Old', status: 'accepted' }),
  ],
  tasks: [
    task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', milestone: 3, revision: 4 }),
    task({
      key: 'run-started',
      slug: 'started',
      title: 'Started one',
      runKey: 'run-7',
      milestone: 3,
      status: 'running',
    }),
    task({ key: 'run-later', slug: 'later', title: 'Later one', milestone: 4 }),
    task({ key: 'run-item', slug: 'item', title: 'Loose item', milestone: null }),
  ],
});

function panel(login: string | null = 'ada', onItems = vi.fn(), milestone: number | 'all' = 'all'): void {
  render(<TaskSections view={view} owner={login === view.owner} milestone={milestone} onItems={onItems} />, {
    wrapper: QueryWrapper,
  });
}

async function openMenu(title: string): Promise<void> {
  await user.click(screen.getByRole('button', { name: `Actions for ${title}` }));
}

async function openEdit(title: string): Promise<void> {
  panel();
  await openMenu(title);
  await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
  await screen.findByLabelText('Title');
}

/** Drags the handle of the task `title` and lifts the pointer over the row `over`. */
function dragOnto(title: string, over: string): void {
  document.elementFromPoint = vi.fn(() => screen.getByText(over).closest('li') as HTMLElement);
  const handle = screen.getByRole('button', { name: `Move ${title}` });
  fireEvent.pointerDown(handle, { pointerId: 1 });
  fireEvent.pointerUp(handle, { pointerId: 1 });
}

beforeEach(() => {
  user = userEvent.setup({ delay: null });
  vi.mocked(addBacklogTasks).mockReset().mockResolvedValue(answer);
  vi.mocked(changeBacklogTask).mockReset().mockResolvedValue(answer);
  vi.mocked(deleteBacklogTask).mockReset().mockResolvedValue(answer);
  vi.mocked(skipBacklogTask).mockReset().mockResolvedValue(answer);
  vi.mocked(runBacklogTaskNow).mockReset().mockResolvedValue(answer);
  vi.mocked(mergeBacklogTask).mockReset();
  vi.mocked(uploadFile)
    .mockReset()
    .mockImplementation((_file, name) => Promise.resolve({ id: `id-${name}`, name, size: 3 }));
  vi.mocked(getBacklogTask)
    .mockReset()
    .mockResolvedValue(taskDetail({ slug: 'pay', revision: 4, description: 'Old text', task: view.tasks[0] }));
  vi.mocked(getBacklogTaskNames).mockReset().mockResolvedValue(taskNamesOf(view));
});

describe('task editing', () => {
  it('adds a task with + Task into the preset milestone and passes the answer on', async () => {
    const onItems = vi.fn();
    panel('ada', onItems, 3);
    await user.click(screen.getByRole('button', { name: '+ Task' }));
    await user.click(await screen.findByLabelText('Title'));
    await user.paste('Pay by card');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [
      expect.objectContaining({ id: 'pay-by-card', title: 'Pay by card', milestone: 3 }),
    ]);
    expect(onItems).toHaveBeenCalledWith(answer);
  });

  it('adds a task with the files given, one path per line', async () => {
    render(<TaskEditorDialog view={view} milestone={3} onItems={vi.fn()} onClose={vi.fn()} />, {
      wrapper: QueryWrapper,
    });
    await user.click(await screen.findByLabelText('Title'));
    await user.paste('Pay by card');
    await user.click(screen.getByLabelText('Files'));
    await user.paste('src/pay.ts\n  ARCHITECTURE.md \n\n');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [
      expect.objectContaining({ id: 'pay-by-card', files: ['src/pay.ts', 'ARCHITECTURE.md'] }),
    ]);
  });

  it('adds a backlog item with a null milestone', async () => {
    panel();
    await user.click(screen.getByRole('button', { name: '+ Task' }));
    await user.click(await screen.findByLabelText('Title'));
    await user.paste('Fresh');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [
      expect.objectContaining({ id: 'fresh', milestone: null }),
    ]);
  });

  it('edits the title and the description with a preview', async () => {
    await openEdit('Pay by card');
    const title = screen.getByLabelText('Title');
    await user.clear(title);
    await user.paste('Pay later');
    const description = screen.getByLabelText('Description');
    await user.clear(description);
    await user.paste('**bold** text');
    await user.click(screen.getByRole('tab', { name: 'Preview' }));
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
      title: 'Pay later',
      description: '**bold** text',
      expectedRevision: 4,
    });
  });

  it('sends the revision and the fields the dialog opened with when the view reloads under it', async () => {
    const opened = task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', revision: 4 });
    const props = { view, milestone: null, onItems: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<TaskEditorDialog {...props} task={opened} />, { wrapper: QueryWrapper });
    await screen.findByLabelText('Title');
    rerender(<TaskEditorDialog {...props} task={{ ...opened, revision: 5, title: 'Planner title' }} />);
    const title = screen.getByLabelText('Title');
    await user.clear(title);
    await user.paste('Pay later');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(getBacklogTask).toHaveBeenCalledTimes(1);
    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', { title: 'Pay later', expectedRevision: 4 });
  });

  it("reads the task's files and the other tasks when the editor opens", async () => {
    vi.mocked(getBacklogTaskNames).mockResolvedValue([
      ...taskNamesOf(view),
      { slug: 'elsewhere', title: 'Task of M9', milestone: 9, status: 'waiting', runKey: null },
    ]);
    const opened = task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', revision: 4 });
    render(<TaskEditorDialog view={view} task={opened} milestone={null} onItems={vi.fn()} onClose={vi.fn()} />, {
      wrapper: QueryWrapper,
    });

    expect(await screen.findByLabelText('Files')).toHaveValue('checkout/card-form.tsx');
    expect(getBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay');
    expect(getBacklogTaskNames).toHaveBeenCalledWith('swarmloop');
    await user.click(screen.getByRole('combobox', { name: 'Dependencies' }));
    expect(screen.getByRole('option', { name: 'Task of M9' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Pay by card' })).not.toBeInTheDocument();
  });

  it("makes a new task's id not repeat a slug of another milestone", async () => {
    vi.mocked(getBacklogTaskNames).mockResolvedValue([
      { slug: 'pay-by-card', title: 'Pay by card', milestone: 9, status: 'merged', runKey: 'run-9' },
    ]);
    render(<TaskEditorDialog view={view} milestone={3} onItems={vi.fn()} onClose={vi.fn()} />, {
      wrapper: QueryWrapper,
    });
    await user.click(await screen.findByLabelText('Title'));
    await user.paste('Pay by card');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [expect.objectContaining({ id: 'pay-by-card-2' })]);
  });

  it('edits the repositories and the dependencies', async () => {
    await openEdit('Pay by card');
    await user.click(screen.getByRole('combobox', { name: 'Repositories' }));
    await user.click(screen.getByRole('option', { name: 'api' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('combobox', { name: 'Dependencies' }));
    expect(screen.queryByRole('option', { name: 'Pay by card' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Later one' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
      repositories: ['shop', 'api'],
      depends: ['later'],
      expectedRevision: 4,
    });
  });

  it('shows the files of the task and sends them only when an edit changes them', async () => {
    const opened = task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', revision: 4 });
    render(<TaskEditorDialog view={view} task={opened} milestone={null} onItems={vi.fn()} onClose={vi.fn()} />, {
      wrapper: QueryWrapper,
    });
    const files = await screen.findByLabelText('Files');
    expect(files).toHaveValue('checkout/card-form.tsx');
    await user.click(files);
    await user.paste('\nskills/pay/SKILL.md');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
      files: ['checkout/card-form.tsx', 'skills/pay/SKILL.md'],
      expectedRevision: 4,
    });
  });

  it('saves an edit through the form alone and tells its page it is done', async () => {
    vi.mocked(changeBacklogTask).mockResolvedValueOnce(answer);
    const onItems = vi.fn();
    const onDone = vi.fn();
    const opened = task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', revision: 4 });
    const detail = taskDetail({ slug: 'pay', revision: 4, description: 'Old text' });
    render(
      <TaskEditorForm
        view={view}
        task={opened}
        detail={detail}
        names={taskNamesOf(view)}
        milestone={null}
        onItems={onItems}
        onDone={onDone}
      />,
    );
    await user.click(screen.getByLabelText('Title'));
    await user.paste(' now');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
      title: 'Pay by card now',
      expectedRevision: 4,
    });
    expect(onItems).toHaveBeenCalledWith(answer);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('shows the refusal of a stale save in the editor and keeps it open', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValueOnce(new Error('pay changed since it was read'));
    await openEdit('Pay by card');
    await user.click(screen.getByLabelText('Title'));
    await user.paste(' now');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('pay changed since it was read');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('shows the note and the files of the task in the editor, and only the owner can add or remove files', async () => {
    const attached = task({
      key: 'run-pay',
      slug: 'pay',
      title: 'Pay by card',
      note: 'Waits for the design',
      revision: 4,
      attachments: [{ id: 'f1', name: 'card.png', size: 3 }],
    });
    const props = { view, task: attached, milestone: null, onItems: vi.fn(), onClose: vi.fn() };
    const { unmount } = render(<TaskEditorDialog {...props} owner />, { wrapper: QueryWrapper });
    expect(await screen.findByText('Waits for the design')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove card.png' }));
    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', { attachments: [], expectedRevision: 4 });
    unmount();

    render(<TaskEditorDialog {...props} />, { wrapper: QueryWrapper });
    await screen.findByText('Waits for the design');
    expect(screen.queryByRole('button', { name: 'Remove card.png' })).not.toBeInTheDocument();
    expect(screen.queryByText('Add files')).not.toBeInTheDocument();
  });

  it('edits the milestone and does not offer an accepted one', async () => {
    await openEdit('Pay by card');
    await user.click(screen.getByRole('combobox', { name: 'Milestone' }));
    expect(screen.queryByRole('option', { name: /Old/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Backlog items' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', { milestone: null, expectedRevision: 4 });
  });

  it('moves by Move to and does not offer an accepted milestone', async () => {
    panel();
    await openMenu('Pay by card');
    await user.click(screen.getByRole('menuitem', { name: 'Move to' }));
    expect(screen.queryByRole('menuitem', { name: /Old/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'M4 · Search' }));

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', { milestone: 4 });
  });

  it('moves by a drop onto a milestone list and onto the backlog items, and shows a refusal', async () => {
    const onItems = vi.fn();
    panel('ada', onItems);
    dragOnto('Pay by card', 'Later one');
    await vi.waitFor(() => expect(onItems).toHaveBeenCalledWith(answer));
    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
      position: 0,
      milestone: 4,
      expectedRevision: 4,
    });

    vi.mocked(changeBacklogTask).mockRejectedValueOnce(new Error('Not allowed'));
    dragOnto('Later one', 'Loose item');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed');
    expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'later', {
      position: 0,
      milestone: null,
      expectedRevision: 0,
    });
  });

  it('makes only a row without a run draggable', () => {
    panel();
    expect(screen.getByRole('button', { name: 'Move Pay by card' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move Started one' })).not.toBeInTheDocument();
  });

  it('runs the task now when the owner clicks Run now', async () => {
    panel();
    await openMenu('Later one');
    await user.click(screen.getByRole('menuitem', { name: 'Run now' }));
    expect(runBacklogTaskNow).toHaveBeenCalledWith('swarmloop', 'later');
  });

  it('offers the owner Run now inside the active milestone too', async () => {
    panel();
    await openMenu('Pay by card');
    expect(screen.getByRole('menuitem', { name: 'Run now' })).toBeInTheDocument();
  });

  it('does not offer Run now to a non-owner', async () => {
    panel('bob');
    await openMenu('Later one');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Run now' })).not.toBeInTheDocument();
  });

  it('asks before Delete and deletes only after the confirm', async () => {
    const onItems = vi.fn();
    panel('ada', onItems);
    await openMenu('Pay by card');
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(deleteBacklogTask).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: /Pay by card/ });
    await user.click(within(dialog).getByRole('button', { name: 'Delete task' }));

    expect(deleteBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay');
    await vi.waitFor(() => expect(onItems).toHaveBeenCalledWith(answer));
  });

  it('offers a started task Open run and Skip, and Skip asks first', async () => {
    panel();
    await openMenu('Started one');
    expect(screen.getByRole('menuitem', { name: 'Open run' })).toHaveAttribute('href', '/runs/run-7');
    expect(screen.queryByRole('menuitem', { name: 'Edit' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Skip' }));
    expect(skipBacklogTask).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Skip task' }));

    expect(skipBacklogTask).toHaveBeenCalledWith('swarmloop', 'started');
  });

  it('shows a refusal of Move to as an alert', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('Task already started'));
    panel();
    await openMenu('Pay by card');
    await user.click(screen.getByRole('menuitem', { name: 'Move to' }));
    await user.click(screen.getByRole('menuitem', { name: 'M4 · Search' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Task already started');
  });

  describe('the files of the task dialog', () => {
    const attached = task({
      key: 'run-pay',
      slug: 'pay',
      title: 'Pay by card',
      revision: 4,
      attachments: [{ id: 'f1', name: 'card.png', size: 3 }],
    });
    const plain = task({ key: 'run-pay', slug: 'pay', title: 'Pay by card', revision: 4 });

    function dialog(opened = plain, onClose = vi.fn()): void {
      render(
        <TaskEditorDialog view={view} task={opened} milestone={null} owner onItems={vi.fn()} onClose={onClose} />,
        {
          wrapper: QueryWrapper,
        },
      );
    }

    it('saves an upload at once with the opened revision, and Save after it with the next one', async () => {
      const onClose = vi.fn();
      dialog(plain, onClose);
      const input = (await screen.findByText('Add files')).querySelector('input') as HTMLInputElement;
      await user.upload(input, new File(['png'], 'card.png', { type: 'image/png' }));
      await waitFor(() =>
        expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
          attachments: ['id-card.png'],
          expectedRevision: 4,
        }),
      );
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add files' })).not.toBeDisabled());
      await user.click(screen.getByLabelText('Title'));
      await user.paste(' now');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'pay', {
        title: 'Pay by card now',
        expectedRevision: 5,
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('writes nothing and closes when Save finds no field changed', async () => {
      const onClose = vi.fn();
      dialog(plain, onClose);
      await user.click(await screen.findByRole('button', { name: 'Save' }));

      expect(changeBacklogTask).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows the refusal of a file save and of Save after someone else changed the task, and stays open', async () => {
      vi.mocked(changeBacklogTask).mockRejectedValue(new Error('pay changed since it was read'));
      const onClose = vi.fn();
      dialog(attached, onClose);
      await user.click(await screen.findByRole('button', { name: 'Remove card.png' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('pay changed since it was read');

      await user.click(screen.getByLabelText('Title'));
      await user.paste(' now');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'pay', {
          title: 'Pay by card now',
          expectedRevision: 4,
        }),
      );
      expect(await screen.findAllByRole('alert')).toHaveLength(2);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('disables Save while a file save runs and sends the next revision after it', async () => {
      let finish: (value: typeof answer) => void = () => undefined;
      vi.mocked(changeBacklogTask).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      dialog(attached);
      await user.click(await screen.findByRole('button', { name: 'Remove card.png' }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      finish(answer);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Remove card.png' }));

      expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'pay', { attachments: [], expectedRevision: 5 });
    });

    it('waits for an upload to end before Save, then saves the file and closes after it', async () => {
      let finishUpload: () => void = () => undefined;
      vi.mocked(uploadFile).mockImplementationOnce(
        () =>
          new Promise((resolve) => (finishUpload = () => resolve({ id: 'id-card.png', name: 'card.png', size: 3 }))),
      );
      const onClose = vi.fn();
      dialog(plain, onClose);
      const input = (await screen.findByText('Add files')).querySelector('input') as HTMLInputElement;
      await user.upload(input, new File(['png'], 'card.png', { type: 'image/png' }));
      await user.click(screen.getByLabelText('Title'));
      await user.paste(' now');

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(changeBacklogTask).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();

      finishUpload();
      await waitFor(() =>
        expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay', {
          attachments: ['id-card.png'],
          expectedRevision: 4,
        }),
      );
      expect(onClose).not.toHaveBeenCalled();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(changeBacklogTask).toHaveBeenLastCalledWith('swarmloop', 'pay', {
        title: 'Pay by card now',
        expectedRevision: 5,
      });
    });
  });
});
