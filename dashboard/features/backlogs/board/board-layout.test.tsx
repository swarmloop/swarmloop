import type { ReactElement, ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogView } from '@contract/backlog/backlog';
import { changeBacklogTask, getBacklogSubtasks, getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import {
  backlogView,
  boardBacklog,
  boardSubtaskLines,
  boardTaskDetail,
  task,
} from '../../../test/fixtures/backlog-fixtures';
import { mediaWidth, overflowing } from '../../../test/environment/viewport';
import { BoardPlaceholder } from './first-paint';
import { ROW_WIDTH } from './task-cells';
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
  changeBacklogTask: vi.fn(),
  getBacklogTask: vi.fn(),
  getBacklogSubtasks: vi.fn(),
  addBacklogTasks: vi.fn(),
  deleteBacklogTask: vi.fn(),
  mergeBacklogTask: vi.fn(),
  moveBacklogMilestone: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
  runMilestone: vi.fn(),
  acceptMilestone: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getBacklogTask).mockImplementation((_name, slug) => Promise.resolve(boardTaskDetail(slug)));
  vi.mocked(getBacklogSubtasks).mockResolvedValue(boardSubtaskLines());
});

const LONG = 'Averyveryveryverylongwordthatwouldpushthepagesidewaysifnothingwrappedit-0123456789';

/** A backlog with ten tasks in each of its milestones, some with a long title, dependencies and subtasks. */
function crowdedBacklog(): BacklogView {
  const view = boardBacklog();
  const tasks = view.milestones.flatMap((item) =>
    Array.from({ length: 10 }, (_, index) =>
      task({
        key: `run-m${item.number}-${index}`,
        slug: `m${item.number}-${index}`,
        title: index % 3 === 0 ? `${LONG} ${index}` : `Task ${index} of ${item.title}`,
        milestone: item.number,
        position: index,
        status: 'waiting',
        depends: index > 0 ? [`m${item.number}-${index - 1}`] : [],
        covers: ['M1.R1', 'M1.R2'],
        usd: 1234.5,
        elapsedMs: 3_600_000,
      }),
    ),
  );
  return { ...view, tasks };
}

function crowded(): HTMLElement {
  return render(<BoardTable view={crowdedBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper }).container;
}

beforeEach(() => {
  vi.mocked(changeBacklogTask).mockReset().mockResolvedValue(backlogView());
});

describe('the board at 375 px', () => {
  mediaWidth(375);

  it('shows each task as a two-line card without the column names', () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    const card = screen.getByText('Task f121').closest('li') as HTMLElement;
    expect(getComputedStyle(card.firstElementChild as HTMLElement).display).toBe('flex');
    expect(within(card).getByText('f121')).toBeInTheDocument();
    expect(within(card).getByRole('group', { name: 'Depends on' })).toHaveTextContent('f95');
    expect(screen.queryByText('Covers')).not.toBeInTheDocument();
  });

  it('folds a group on a click on its header', async () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'M1 · Board' }));

    expect(screen.queryByText('Task f121')).not.toBeInTheDocument();
  });

  it('moves a task by a touch drag on its handle and sends the PATCH', () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });
    document.elementFromPoint = vi.fn(() => screen.getByText('Task f130').closest('li') as HTMLElement);
    const handle = screen.getByRole('button', { name: 'Move Task f124' });

    fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 90 });

    expect(changeBacklogTask).toHaveBeenCalledWith('swarmloop', 'f124', {
      position: 0,
      milestone: 2,
      expectedRevision: 0,
    });
  });

  it('gives a handle a touch target of 40 px', () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    expect(getComputedStyle(screen.getByRole('button', { name: 'Move Task f124' })).height).toBe('40px');
  });

  it('opens the card of the task the path names and closes it with its chevron', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop/tasks/f122');
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    expect(await screen.findByRole('link', { name: 'Write the header' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide details of Task f122' }));

    expect(window.location.pathname).toBe('/backlogs/swarmloop');
    expect(screen.queryByRole('link', { name: 'Write the header' })).not.toBeInTheDocument();
  });

  it('does not overflow sideways with ten tasks per milestone', () => {
    expect(overflowing(crowded())).toEqual([]);
  });

  it('shows a split task’s subtasks as cards too', async () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f122' }));

    expect(await screen.findByRole('link', { name: 'Write the header' })).toBeInTheDocument();
  });
});

describe('the board at 1280 px', () => {
  mediaWidth(1280);

  it('renders rows with the column names, as on the desktop', () => {
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    const row = screen.getByText('Task f121').closest('li') as HTMLElement;
    expect(getComputedStyle(row.firstElementChild as HTMLElement).display).toBe('grid');
    expect(screen.getByText('Covers')).toBeInTheDocument();
  });

  it('does not overflow sideways with ten tasks per milestone', () => {
    expect(overflowing(crowded())).toEqual([]);
  });
});

/** A browser that measures every observed element as `width` px wide. */
function measuring(width: number): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: (entries: { contentRect: { width: number } }[]) => void) {}
      observe(): void {
        this.report([{ contentRect: { width } }]);
      }
      disconnect(): void {}
    },
  );
}

describe('the board beside an open panel on a wide screen', () => {
  mediaWidth(1280);
  afterEach(() => vi.unstubAllGlobals());

  it('shows cards when its own column is narrower than a row, so the page does not scroll sideways', () => {
    measuring(536);
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    const card = screen.getByText('Task f121').closest('li') as HTMLElement;
    expect(getComputedStyle(card.firstElementChild as HTMLElement).display).toBe('flex');
    expect(screen.queryByText('Covers')).not.toBeInTheDocument();
  });

  it('shows the subtasks of a split task as cards too', async () => {
    measuring(536);
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Show details of Task f122' }));

    const subtask = (await screen.findByRole('link', { name: 'Write the header' })).closest('li') as HTMLElement;
    expect(getComputedStyle(subtask).gridTemplateColumns).toBe('minmax(0, 1fr) auto');
  });

  it('keeps the rows when its column is as wide as a row', () => {
    measuring(1000);
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });

    expect(screen.getByText('Covers')).toBeInTheDocument();
  });

  it('switches to cards below the width its columns, gaps and padding give, which is 860 px', () => {
    expect(ROW_WIDTH).toBe(860);

    measuring(ROW_WIDTH);
    const wide = render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });
    expect(screen.getByText('Covers')).toBeInTheDocument();
    wide.unmount();

    measuring(ROW_WIDTH - 1);
    render(<BoardTable view={boardBacklog()} owner onView={vi.fn()} />, { wrapper: Wrapper });
    expect(screen.queryByText('Covers')).not.toBeInTheDocument();
  });
});

describe('the board at 1440 px', () => {
  mediaWidth(1440);

  it('does not overflow sideways with ten tasks per milestone', () => {
    expect(overflowing(crowded())).toEqual([]);
  });
});

describe('the board on first paint', () => {
  it('shows the layout of the table with placeholders before the backlog is there', () => {
    render(<BoardPlaceholder />);

    expect(screen.getByRole('status', { name: 'Loading the board' })).toHaveAttribute('aria-busy', 'true');
  });
});
