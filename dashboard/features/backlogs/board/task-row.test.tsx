import type { ReactElement, ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskStateWord } from '@contract/states/state-words';
import { localTime } from '../../../lib/format/format';
import {
  changeBacklogTask,
  getBacklogSubtasks,
  getBacklogTask,
  mergeBacklogTask,
} from '../../../lib/endpoints/backlog-endpoints';
import {
  backlogView,
  boardBacklog,
  boardSubtaskLines,
  boardTaskDetail,
  task,
} from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../../shell';
import { TaskRow } from './task-row';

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
  mergeBacklogTask: vi.fn(),
  getBacklogTask: vi.fn(),
  getBacklogSubtasks: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
}));

const onView = vi.fn();

function row(slug: string, owner = true, view = boardBacklog()): HTMLElement {
  const shown = view.tasks.find((item) => item.slug === slug)!;
  render(
    <ul>
      <TaskRow
        view={view}
        task={shown}
        place={{ group: 'tasks:M1', index: 0, count: 5 }}
        owner={owner}
        onView={onView}
        onDrop={vi.fn()}
      />
    </ul>,
    { wrapper: Wrapper },
  );
  return screen.getAllByRole('listitem')[0];
}

function rowOfTask(overrides: Parameters<typeof task>[0]): HTMLElement {
  const view = backlogView({ tasks: [task(overrides)] });
  return row('pay-by-card', true, view);
}

beforeEach(() => {
  onView.mockReset();
  vi.mocked(getBacklogTask).mockImplementation((_name, slug) => Promise.resolve(boardTaskDetail(slug)));
  vi.mocked(getBacklogSubtasks).mockResolvedValue(boardSubtaskLines());
  vi.mocked(mergeBacklogTask).mockReset();
});

describe('TaskRow state', () => {
  it('marks a task whose run waits for a person with the run word', () => {
    const shown = within(row('f123'));

    expect(shown.getByText('Waiting for you')).toBeInTheDocument();
  });

  it("shows the run's own word for a task whose run failed", () => {
    const run = { state: 'failed' as const, stateReason: { code: 'loop-limit', message: 'Looped' }, outcome: null };
    const { word } = taskStateWord({ status: 'running', run }, localTime);
    const today = taskStateWord({ status: 'running' }, localTime).word;
    const shown = within(rowOfTask({ status: 'running', runKey: 'run-1', run }));

    expect(word).not.toBe(today);
    expect(shown.getByText(word)).toBeInTheDocument();
  });

  it("keeps today's word for a task whose run is working", () => {
    const { word } = taskStateWord({ status: 'running' }, localTime);
    const shown = within(row('f95'));

    expect(shown.getAllByText(word).length).toBeGreaterThan(0);
    expect(shown.queryByText('Waiting for you')).not.toBeInTheDocument();
  });

  it('shows the step and a thin progress bar while the run works, and none otherwise', () => {
    const working = within(row('f95'));

    expect(working.getByText('implement')).toBeInTheDocument();
    expect(working.getByRole('progressbar', { name: 'Run progress' })).toHaveAttribute('aria-valuenow', '67');
  });

  it('shows no progress bar for a task that has not started or waits for a person', () => {
    expect(within(row('f121')).queryByRole('progressbar')).not.toBeInTheDocument();
  });
});

describe('TaskRow figures', () => {
  it('shows elapsed time and the time left while it runs', () => {
    expect(within(row('f95')).getByText('10m 0s · ~5m 0s left')).toBeInTheDocument();
  });

  it('shows the total once the task is done, and its cost', () => {
    const shown = within(rowOfTask({ status: 'merged', runKey: 'run-1', usd: 4.5, elapsedMs: 3_700_000 }));

    expect(shown.getByText('1h 1m')).toBeInTheDocument();
    expect(shown.getByText('$4.50')).toBeInTheDocument();
    expect(shown.queryByText(/left/)).not.toBeInTheDocument();
  });

  it('shows the cost of a running task', () => {
    expect(within(row('f95')).getByText('$12.50')).toBeInTheDocument();
  });

  it('shows no cost before anything is spent', () => {
    expect(within(row('f121')).queryByText(/\$/)).not.toBeInTheDocument();
  });

  it('shows how many requirements it covers and lists them in the tooltip', async () => {
    const shown = within(row('f121'));

    await userEvent.hover(shown.getByLabelText('Covers 2'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Covers M1.R8, M1.R9');
  });

  it('shows its order number and its id', () => {
    const shown = within(row('f121'));

    expect(shown.getByText('1')).toBeInTheDocument();
    expect(shown.getByText('f121')).toBeInTheDocument();
  });
});

describe('TaskRow depends', () => {
  it('shows a task that is not merged amber', () => {
    expect(within(row('f121')).getByText('f95')).toHaveAttribute('data-met', 'false');
  });

  it('shows a merged or skipped task muted', () => {
    const view = boardBacklog();
    view.tasks = view.tasks.map((item) => (item.slug === 'f95' ? { ...item, status: 'merged' as const } : item));
    expect(within(row('f121', true, view)).getByText('f95')).toHaveAttribute('data-met', 'true');
  });

  it('skips a dependency that is no task of the backlog', () => {
    const view = boardBacklog();
    view.tasks = view.tasks.map((item) => (item.slug === 'f121' ? { ...item, depends: ['f95', 'M1.R1'] } : item));

    expect(within(row('f121', true, view)).queryByText('M1.R1')).not.toBeInTheDocument();
  });
});

describe('TaskRow links', () => {
  it('links the title and Run to its run, and each merge request', () => {
    const shown = within(row('f95'));

    expect(shown.getByRole('link', { name: 'Task f95' })).toHaveAttribute('href', '/runs/run-f95');
    expect(shown.getByRole('link', { name: 'Open run Task f95' })).toHaveAttribute('href', '/runs/run-f95');
    expect(shown.getByRole('link', { name: 'Merge request 1 of Task f95' })).toHaveAttribute(
      'href',
      'https://code.example/shop/-/merge_requests/7',
    );
  });

  it('moves nothing on hover', async () => {
    const element = row('f95');
    const before = element.outerHTML;

    await userEvent.hover(within(element).getByRole('link', { name: 'Task f95' }));
    await userEvent.hover(element);

    expect(element.outerHTML).toBe(before);
  });

  it('has a drag handle only while the task has no run', () => {
    expect(within(row('f121')).getByRole('button', { name: 'Move Task f121' })).toBeInTheDocument();
  });

  it('has no drag handle once the task has a run', () => {
    expect(within(row('f95')).queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
  });
});

describe('TaskRow merge', () => {
  it('shows Merge to the owner while the task waits for the OK and passes the answer on', async () => {
    const answer = backlogView({ paused: true });
    vi.mocked(mergeBacklogTask).mockResolvedValue(answer);
    const shown = within(rowOfTask({ runKey: 'run-1', waitsForOk: true }));

    await userEvent.click(shown.getByRole('button', { name: 'Merge' }));

    expect(mergeBacklogTask).toHaveBeenCalledWith('swarmloop', 'pay-by-card');
    expect(onView).toHaveBeenCalledWith(answer);
  });

  it('shows Merge to nobody else, nor when the task does not wait', () => {
    row('f95');
    expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  });

  it('hides Merge from anyone but the owner', () => {
    const view = backlogView({ tasks: [task({ runKey: 'run-1', waitsForOk: true })] });
    row('pay-by-card', false, view);

    expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  });

  it('shows a refusal', async () => {
    vi.mocked(mergeBacklogTask).mockRejectedValue(new Error('Not green yet'));
    const shown = within(rowOfTask({ runKey: 'run-1', waitsForOk: true }));

    await userEvent.click(shown.getByRole('button', { name: 'Merge' }));

    expect(await shown.findByRole('alert')).toHaveTextContent('Not green yet');
  });

  it('shows the note of a task without opening it', () => {
    const shown = within(rowOfTask({ note: 'Waits for review' }));

    expect(shown.getByText('Waits for review')).toBeInTheDocument();
  });

  it('shows the note of a split task, whose chevron opens its subtasks', () => {
    const view = boardBacklog();
    view.tasks = view.tasks.map((item) =>
      item.slug === 'f122' ? { ...item, note: 'Next try on the next tick' } : item,
    );

    expect(within(row('f122', true, view)).getByText('Next try on the next tick')).toBeInTheDocument();
  });

  it('opens an epic to its subtask lines and a task without subtasks to its description', async () => {
    const epic = within(row('f122'));
    await userEvent.click(epic.getByRole('button', { name: /Show details of/ }));

    expect(await epic.findByRole('link', { name: boardSubtaskLines()[0].title })).toBeInTheDocument();
    expect(getBacklogSubtasks).toHaveBeenCalledWith('swarmloop', 'f122');
    expect(getBacklogTask).not.toHaveBeenCalled();
  });

  it('opens a task without subtasks to its description, never to subtask lines', async () => {
    const plain = within(row('f121'));
    await userEvent.click(plain.getByRole('button', { name: /Show details of/ }));

    expect((await plain.findAllByText('Add the card form.'))[0]).toBeInTheDocument();
    expect(getBacklogTask).toHaveBeenCalledWith('swarmloop', 'f121');
    expect(getBacklogSubtasks).not.toHaveBeenCalled();
  });

  describe('the open task of the path', () => {
    const open = /Hide details of/;

    it('opens the row the path names and keeps the others closed', () => {
      window.history.pushState(null, '', '/backlogs/swarmloop/tasks/f122');

      expect(within(row('f122')).getByRole('button', { name: open })).toBeInTheDocument();
    });

    it('keeps a row closed when the path names another task', () => {
      window.history.pushState(null, '', '/backlogs/swarmloop/tasks/f123');

      expect(within(row('f122')).queryByRole('button', { name: open })).not.toBeInTheDocument();
    });

    it('closes the open row when another row opens', async () => {
      const view = boardBacklog();
      render(
        <ul>
          {['f121', 'f124'].map((slug, index) => (
            <TaskRow
              key={slug}
              view={view}
              task={view.tasks.find((item) => item.slug === slug)!}
              place={{ group: 'tasks:M1', index, count: 2 }}
              owner
              onView={onView}
              onDrop={vi.fn()}
            />
          ))}
        </ul>,
        { wrapper: Wrapper },
      );

      await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f121' }));
      await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f124' }));

      expect(window.location.pathname).toBe('/backlogs/swarmloop/tasks/f124');
      expect(screen.getByRole('button', { name: 'Hide details of Task f124' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show details of Task f121' })).toBeInTheDocument();
    });

    it('goes back to the backlog when the editor of the open task is done', async () => {
      vi.mocked(changeBacklogTask).mockResolvedValueOnce(boardBacklog());
      window.history.pushState(null, '', '/backlogs/swarmloop/tasks/f124');
      const shown = within(row('f124'));

      await userEvent.click(await shown.findByLabelText('Title'));
      await userEvent.paste(' now');
      await userEvent.click(shown.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(window.location.pathname).toBe('/backlogs/swarmloop'));
      expect(shown.queryByRole('button', { name: /Hide details of/ })).not.toBeInTheDocument();
    });

    it('pushes the task path on a click, closes it on a second click and reopens it on Back', async () => {
      const shown = within(row('f122'));

      await userEvent.click(shown.getByRole('button', { name: /Show details of/ }));
      expect(window.location.pathname).toBe('/backlogs/swarmloop/tasks/f122');
      expect(shown.getByRole('button', { name: open })).toBeInTheDocument();

      await userEvent.click(shown.getByRole('button', { name: open }));
      expect(window.location.pathname).toBe('/backlogs/swarmloop');
      expect(shown.queryByRole('button', { name: open })).not.toBeInTheDocument();

      act(() => window.history.back());
      await waitFor(() => expect(shown.getByRole('button', { name: open })).toBeInTheDocument());
    });
  });
});
