import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { uploadFile } from '../../../lib/endpoints/endpoints';
import { backlogView, task } from '../../../test/backlog-fixtures';
import { BacklogTaskRow } from './backlog-task-row';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  mergeBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
}));
vi.mock('../../../lib/endpoints/endpoints', () => ({ uploadFile: vi.fn() }));

const sketch = { id: 'sketch.png', name: 'sketch.png', size: 3, path: '/files/backlog-task-1/attachments/sketch.png' };
const brief = { id: 'brief.pdf', name: 'brief.pdf', size: 3, path: '/files/backlog-task-1/attachments/brief.pdf' };
const onView = vi.fn();

function row(overrides: Parameters<typeof task>[0] = {}, owner = true): void {
  render(
    <ul>
      <BacklogTaskRow view={backlogView()} task={task(overrides)} owner={owner} onView={onView} />
    </ul>,
  );
}

beforeEach(() => {
  vi.mocked(changeBacklogTask).mockReset();
  vi.mocked(changeBacklogTask).mockResolvedValue(backlogView());
  vi.mocked(uploadFile).mockReset();
  onView.mockReset();
});

describe('BacklogTaskRow files', () => {
  it("shows the task's pictures and files", () => {
    row({ attachments: [sketch, brief] });

    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'brief.pdf' })).toHaveAttribute(
      'href',
      '/swarmloop-api/files/backlog-task-1/attachments/brief.pdf',
    );
  });

  it('removes a file by sending the ids the task keeps', async () => {
    row({ attachments: [sketch, brief] });

    await userEvent.click(screen.getByRole('button', { name: 'Remove sketch.png' }));

    await waitFor(() => expect(onView).toHaveBeenCalled());
    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay-by-card', { attachments: ['brief.pdf'] });
  });

  it('adds an uploaded file to the ids the task already has', async () => {
    vi.mocked(uploadFile).mockResolvedValue({ id: 'u1', name: 'new.png', size: 3 });
    row({ attachments: [sketch] });

    fireEvent.change(screen.getByLabelText('Add files'), { target: { files: [new File(['abc'], 'new.png')] } });

    await waitFor(() =>
      expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay-by-card', { attachments: ['sketch.png', 'u1'] }),
    );
    await waitFor(() => expect(onView).toHaveBeenCalled());
  });

  it('says in words why a change was refused', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task has started'));
    row({ attachments: [sketch] });

    await userEvent.click(screen.getByRole('button', { name: 'Remove sketch.png' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The task has started');
  });

  it('shows no controls once the task has a run, nor to someone who is not the owner', () => {
    row({ attachments: [sketch], runKey: 'run-1' });
    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Add files')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove sketch.png' })).not.toBeInTheDocument();
  });

  it('shows no controls to someone who is not the owner', () => {
    row({ attachments: [] }, false);

    expect(screen.queryByLabelText('Add files')).not.toBeInTheDocument();
    expect(within(screen.getByRole('listitem')).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});
