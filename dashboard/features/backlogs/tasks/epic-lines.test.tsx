import type { ReactElement, ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { task } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../../shell';
import { EpicBar, EpicCount, EpicSubtasks } from './epic-lines';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogSubtasks: vi.fn() }));

/** The lines load once and apply the live events, so they need the live store. */
function Wrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

const subtask = (title: string, status: BacklogSubtaskView['status'], runKey: string): BacklogSubtaskView => ({
  title,
  state: status === 'running' ? 'working' : status === 'waiting' ? 'waiting' : 'done',
  status,
  step: null,
  runKey,
  usd: 0.5,
  elapsedMs: 1000,
});

const epic = (overrides: Parameters<typeof task>[0] = {}): ReturnType<typeof task> =>
  task({
    subtaskCounts: { merged: 2, running: 1, waiting: 1, total: 4 },
    ...overrides,
  });

const lines = [
  subtask('Done one', 'merged', 'run-d1'),
  subtask('Doing it', 'running', 'run-w1'),
  subtask('Done two', 'merged', 'run-d2'),
  subtask('Later', 'waiting', 'run-l1'),
];

beforeEach(() => {
  vi.mocked(getBacklogSubtasks).mockReset().mockResolvedValue(lines);
});

describe('EpicCount and EpicBar', () => {
  it("says 'N subtasks · M merged' as plain text and draws the subtask bar", () => {
    render(
      <>
        <EpicCount task={epic()} />
        <EpicBar task={epic()} />
      </>,
    );

    expect(screen.getByText('4 subtasks · 2 merged')).toBeInTheDocument();
    const bar = screen.getByRole('img', { name: /Subtasks/ });
    expect(within(bar).getAllByTestId('segment')).toHaveLength(3);
  });

  it('draws no bar on a merged epic, and still says its count', () => {
    render(
      <>
        <EpicCount task={epic({ status: 'merged' })} />
        <EpicBar task={epic({ status: 'merged' })} />
      </>,
    );

    expect(screen.getByText('4 subtasks · 2 merged')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('draws nothing for a task that has not split', () => {
    const { container } = render(
      <>
        <EpicCount task={task()} />
        <EpicBar task={task()} />
      </>,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe('EpicSubtasks', () => {
  it("lists the open subtasks first, then '✓ N merged' which opens the merged ones", async () => {
    render(<EpicSubtasks name="swarmloop" slug="pay-by-card" />, { wrapper: Wrapper });

    expect((await screen.findAllByRole('link')).map((link) => link.textContent)).toEqual(['Doing it', 'Later']);
    expect(getBacklogSubtasks).toHaveBeenCalledWith('swarmloop', 'pay-by-card');
    expect(screen.queryByText('Done one')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '✓ 2 merged' }));

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Doing it',
      'Later',
      'Done one',
      'Done two',
    ]);
  });

  it('puts a subtask that needs a person first and counts skipped ones apart from the merged', async () => {
    vi.mocked(getBacklogSubtasks).mockResolvedValue([
      subtask('Later', 'waiting', 'run-l1'),
      subtask('Doing it', 'running', 'run-w1'),
      subtask('Closed one', 'blocked', 'run-b1'),
      subtask('Done one', 'merged', 'run-d1'),
      subtask('Skipped one', 'skipped', 'run-s1'),
    ]);
    render(<EpicSubtasks name="swarmloop" slug="pay-by-card" />, { wrapper: Wrapper });

    expect((await screen.findAllByRole('link')).map((link) => link.textContent)).toEqual([
      'Closed one',
      'Doing it',
      'Later',
    ]);

    await userEvent.click(screen.getByRole('button', { name: '✓ 1 merged · 1 skipped' }));

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Closed one',
      'Doing it',
      'Later',
      'Done one',
      'Skipped one',
    ]);
  });

  it('links each line to its run and shows its money', async () => {
    render(<EpicSubtasks name="swarmloop" slug="pay-by-card" />, { wrapper: Wrapper });

    expect(await screen.findByRole('link', { name: 'Doing it' })).toHaveAttribute('href', '/runs/run-w1');
    expect(screen.getAllByText('$0.50')).toHaveLength(2);
  });
});
