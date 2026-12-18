import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { TaskSections } from './task-sections';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  mergeBacklogTask: vi.fn(),
  changeBacklogTask: vi.fn(),
  deleteBacklogTask: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  skipBacklogTask: vi.fn(),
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
  render(<TaskSections view={backlogView({ tasks })} owner={owner} milestone={3} onView={vi.fn()} />);
}

const card = (name: string): HTMLElement => screen.getByRole('region', { name });

beforeEach(() => {
  vi.mocked(changeBacklogTask).mockReset();
  vi.mocked(changeBacklogTask).mockResolvedValue(backlogView());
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
      task({ slug: 'after', key: 'after-k', title: 'After', position: 3, status: 'waiting', depends: ['base'] }),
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
