import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addBacklogTasks, changeBacklogTask, getBacklogTaskNames } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, itemsPart, task } from '../../../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { lastPlaceOf } from '../drag/milestone-groups';
import { MilestoneRow } from '../milestones/milestone-row';
import { TaskSections } from './task-sections';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  addBacklogTasks: vi.fn(),
  mergeBacklogTask: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
  getBacklogTaskNames: vi.fn(),
}));

const working = { state: 'working' as const, stateReason: null, outcome: null };
type Task = ReturnType<typeof task>;

const waiting = (count: number, from = 0): Task[] =>
  Array.from({ length: count }, (_, index) =>
    task({
      slug: `wait-${from + index}`,
      key: `wait-key-${from + index}`,
      title: `Waiting ${from + index}`,
      position: from + index,
      status: 'waiting',
    }),
  );

const merged = (count: number): Task[] =>
  Array.from({ length: count }, (_, index) =>
    task({
      slug: `done-${index}`,
      key: `done-key-${index}`,
      title: `Merged ${index}`,
      position: 100 + index,
      status: 'merged',
      runKey: `done-run-${index}`,
      mergedAt: `2026-12-0${index + 1}T10:00:00Z`,
    }),
  );

function sections(tasks: Task[], owner = true): void {
  render(<TaskSections view={backlogView({ tasks })} owner={owner} milestone={3} onItems={vi.fn()} />);
}

const card = (name: string): HTMLElement => screen.getByRole('region', { name });

beforeEach(() => {
  vi.mocked(changeBacklogTask).mockReset();
  vi.mocked(changeBacklogTask).mockResolvedValue(itemsPart());
  vi.mocked(addBacklogTasks).mockReset().mockResolvedValue(itemsPart());
  vi.mocked(getBacklogTaskNames).mockReset().mockResolvedValue([]);
});

describe('TaskSections folds', () => {
  it("shows three Up next rows and 'Show N more', with the full count in the title", async () => {
    sections(waiting(5));

    expect(within(card('UP NEXT')).getAllByRole('listitem')).toHaveLength(3 + 1);
    expect(screen.getByRole('heading', { name: 'UP NEXT 5' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));

    expect(within(card('UP NEXT')).getAllByRole('listitem')).toHaveLength(5);
  });

  it("shows five Merged rows and 'Show N more merged'", async () => {
    sections(merged(7));

    expect(screen.getByRole('heading', { name: 'MERGED 7' })).toBeInTheDocument();
    expect(within(card('MERGED')).getByText('Merged 6')).toBeInTheDocument();
    expect(within(card('MERGED')).queryByText('Merged 0')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 more merged' }));

    expect(within(card('MERGED')).getByText('Merged 0')).toBeInTheDocument();
  });

  it('says what is empty in plain words', () => {
    sections([]);

    expect(screen.getByText('Nothing is running.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is merged yet.')).toBeInTheDocument();
  });
});

describe('TaskSections drag', () => {
  it('puts the handle on tasks without a run only and drops with the place in the whole group', async () => {
    sections([
      task({ slug: 'busy', key: 'busy-k', title: 'Busy', position: 0, runKey: 'run-busy', run: working, step: 'plan' }),
      ...waiting(2, 1),
    ]);

    expect(screen.queryByRole('button', { name: 'Move Busy' })).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Move Waiting 1' }).focus();
    await userEvent.keyboard(' {ArrowDown} ');

    expect(changeBacklogTask).toHaveBeenCalledExactlyOnceWith('swarmloop', 'wait-1', {
      position: 2,
      milestone: 3,
      expectedRevision: 0,
    });
  });

  it("shows the server's sentence under Up next when it refuses the drop", async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('M4 needs M5, which is not queued before it.'));
    sections(waiting(2));

    screen.getByRole('button', { name: 'Move Waiting 0' }).focus();
    await userEvent.keyboard(' {ArrowDown} ');

    expect(await screen.findByRole('alert')).toHaveTextContent('M4 needs M5, which is not queued before it.');
  });
});

describe('TaskSections dropped on the list of milestones and on Backlog items', () => {
  const picks = backlogFiguresView().backlogs[0]?.scope.milestones ?? [];
  const open = picks.find((pick) => pick.status !== 'accepted');
  const accepted = picks.find((pick) => pick.status === 'accepted');

  /** Up next beside the milestone rows of the list on the left and a stand-in for the Backlog items pill. */
  function board(tasks: Task[], milestone: number | 'items' = 3): void {
    if (!open || !accepted) throw new Error('the fixture needs an open and an accepted milestone');
    render(
      <>
        <ul>
          <MilestoneRow pick={open} backlog="swarmloop" paused={false} selected={false} onPick={vi.fn()} />
          <MilestoneRow pick={accepted} backlog="swarmloop" paused={false} selected={false} onPick={vi.fn()} />
        </ul>
        <button type="button" {...lastPlaceOf(null)}>
          Backlog items
        </button>
        <p>outside</p>
        <TaskSections view={backlogView({ tasks })} owner milestone={milestone} onItems={vi.fn()} />
      </>,
    );
  }
  const dragTo = (handle: string, at: HTMLElement): void => {
    document.elementFromPoint = vi.fn(() => at);
    const button = screen.getByRole('button', { name: `Move ${handle}` });
    fireEvent.pointerDown(button, { pointerId: 1 });
    fireEvent.pointerUp(button, { pointerId: 1 });
  };
  const rowOf = (pick: { number: number; title: string }): HTMLElement =>
    screen.getByText(`M${pick.number} · ${pick.title}`).closest('li') as HTMLElement;

  it('sends the task to the end of an open milestone of the list', async () => {
    board(waiting(2));
    dragTo('Waiting 0', rowOf(open as { number: number; title: string }));

    await vi.waitFor(() => expect(changeBacklogTask).toHaveBeenCalledTimes(1));
    expect(changeBacklogTask).toHaveBeenCalledExactlyOnceWith('swarmloop', 'wait-0', {
      position: Number.MAX_SAFE_INTEGER,
      milestone: open?.number,
      expectedRevision: 0,
    });
  });

  it('sends a task of a milestone to Backlog items as no milestone', async () => {
    board(waiting(2));
    dragTo('Waiting 1', screen.getByRole('button', { name: 'Backlog items' }));

    await vi.waitFor(() => expect(changeBacklogTask).toHaveBeenCalledTimes(1));
    expect(changeBacklogTask).toHaveBeenCalledExactlyOnceWith('swarmloop', 'wait-1', {
      position: Number.MAX_SAFE_INTEGER,
      milestone: null,
      expectedRevision: 0,
    });
  });

  it('sends a task from Backlog items to a milestone of the list', async () => {
    board(
      waiting(2).map((item) => ({ ...item, milestone: null })),
      'items',
    );
    dragTo('Waiting 0', rowOf(open as { number: number; title: string }));

    await vi.waitFor(() => expect(changeBacklogTask).toHaveBeenCalledTimes(1));
    expect(changeBacklogTask).toHaveBeenCalledExactlyOnceWith('swarmloop', 'wait-0', {
      position: Number.MAX_SAFE_INTEGER,
      milestone: open?.number,
      expectedRevision: 0,
    });
  });

  it('changes nothing on an accepted milestone or outside any place', async () => {
    board(waiting(2));
    dragTo('Waiting 0', rowOf(accepted as { number: number; title: string }));
    dragTo('Waiting 0', screen.getByText('outside'));
    // A move is sent a moment after the drop: a valid drop after them shows that no earlier one was sent.
    dragTo('Waiting 0', rowOf(open as { number: number; title: string }));

    await vi.waitFor(() => expect(changeBacklogTask).toHaveBeenCalledTimes(1));
    expect(changeBacklogTask).toHaveBeenCalledExactlyOnceWith('swarmloop', 'wait-0', {
      position: Number.MAX_SAFE_INTEGER,
      milestone: open?.number,
      expectedRevision: 0,
    });
  });

  it("shows the server's sentence and keeps the row when the drop is refused", async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('M4 needs M5, which is not queued before it.'));
    board(waiting(2));
    dragTo('Waiting 0', rowOf(open as { number: number; title: string }));

    expect(await screen.findByRole('alert')).toHaveTextContent('M4 needs M5, which is not queued before it.');
    expect(screen.getByText('Waiting 0')).toBeInTheDocument();
  });
});

describe('TaskSections for Backlog items and All milestones', () => {
  it('lists only the tasks with no milestone for items', () => {
    const tasks = [
      task({ slug: 'loose', key: 'loose-k', title: 'Loose', milestone: null, status: 'waiting', position: 0 }),
      task({ slug: 'm3', key: 'm3-k', title: 'Milestone three', milestone: 3, status: 'waiting', position: 1 }),
    ];
    render(<TaskSections view={backlogView({ tasks })} owner milestone="items" onItems={vi.fn()} />);

    expect(within(card('UP NEXT')).getByText('Loose')).toBeInTheDocument();
    expect(screen.queryByText('Milestone three')).not.toBeInTheDocument();
  });

  it('adds a task with + Task on Backlog items with no milestone', async () => {
    const user = userEvent.setup({ delay: null });
    render(<TaskSections view={backlogView()} owner milestone="items" onItems={vi.fn()} />, { wrapper: QueryWrapper });

    await user.click(screen.getByRole('button', { name: '+ Task' }));
    expect(await screen.findByRole('combobox', { name: 'Milestone' })).toHaveTextContent('Backlog items');
    await user.click(screen.getByLabelText('Title'));
    await user.paste('Fresh item');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(addBacklogTasks).toHaveBeenCalledWith('swarmloop', [
      expect.objectContaining({ title: 'Fresh item', milestone: null }),
    ]);
  });

  it('names the milestone of each row in All milestones, and names none in one milestone list', () => {
    const tasks = [
      task({ slug: 'eight', key: 'eight-k', title: 'Eight', milestone: 8, status: 'waiting', position: 0 }),
      task({ slug: 'loose', key: 'loose-k', title: 'Loose', milestone: null, status: 'waiting', position: 1 }),
    ];
    const { unmount } = render(<TaskSections view={backlogView({ tasks })} owner milestone="all" onItems={vi.fn()} />);

    expect(within(card('UP NEXT')).getByText('M8')).toBeInTheDocument();
    expect(within(card('UP NEXT')).getByText('Backlog items')).toBeInTheDocument();
    unmount();

    render(<TaskSections view={backlogView({ tasks })} owner milestone={8} onItems={vi.fn()} />);
    expect(screen.getByText('Eight')).toBeInTheDocument();
    expect(screen.queryByText('M8')).not.toBeInTheDocument();
    expect(screen.queryByText('Backlog items')).not.toBeInTheDocument();
  });
});

describe('TaskSections scenario', () => {
  it('lists a running task, a running epic, waiting tasks and merged ones, every row linked to its run', () => {
    sections([
      task({
        slug: 'plain',
        key: 'plain-k',
        title: 'Plain',
        position: 0,
        runKey: 'plain-run',
        run: working,
        step: 'implement',
      }),
      task({
        slug: 'epic',
        key: 'epic-k',
        title: 'Epic',
        position: 1,
        runKey: 'epic-run',
        run: working,
        subtaskCounts: { merged: 1, running: 1, waiting: 0, total: 2 },
      }),
      task({ slug: 'base', key: 'base-k', title: 'Base', position: 2, status: 'waiting' }),
      task({
        slug: 'after',
        key: 'after-k',
        title: 'After',
        position: 3,
        status: 'waiting',
        depends: ['base'],
        waitsFor: 'base',
      }),
      ...merged(1),
      task({ slug: 'skip', key: 'skip-k', title: 'Skipped', position: 200, status: 'skipped' }),
    ]);

    expect(screen.getByRole('heading', { name: 'RUNNING 2' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'UP NEXT 2' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'MERGED 2' })).toBeInTheDocument();
    expect(screen.getByText('2 subtasks · 1 merged')).toBeInTheDocument();
    expect(screen.getByText('waits for base')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(1);
    for (const [title, key] of [
      ['Plain', 'plain-k'],
      ['Epic', 'epic-k'],
      ['Base', 'base-k'],
      ['After', 'after-k'],
      ['Merged 0', 'done-key-0'],
      ['Skipped', 'skip-k'],
    ]) {
      expect(screen.getByRole('link', { name: title })).toHaveAttribute('href', `/runs/${key}`);
    }
  });
});
