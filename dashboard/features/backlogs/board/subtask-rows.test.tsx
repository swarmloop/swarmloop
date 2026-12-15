import type { ReactElement, ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { boardBacklog, boardSubtaskLines, itemsPart, rowChanges } from '../../../test/fixtures/backlog-fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../../shell';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { SubtaskRows } from './subtask-rows';

/** The lines load once and apply the live events, so they need the live store. */
function Wrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogSubtasks: vi.fn() }));

beforeEach(() => {
  vi.mocked(getBacklogSubtasks).mockReset().mockResolvedValue(boardSubtaskLines());
});

describe('SubtaskRows', () => {
  it('reads the subtask lines of the task and links each to its run', async () => {
    const task = boardBacklog().tasks.find((item) => item.slug === 'f122')!;
    const lines = boardSubtaskLines();
    render(
      <ul>
        <SubtaskRows name="swarmloop" task={task} />
      </ul>,
      { wrapper: Wrapper },
    );

    const link = await screen.findByRole('link', { name: lines[0].title });
    expect(link).toHaveAttribute('href', `/runs/${lines[0].runKey}`);
    expect(getBacklogSubtasks).toHaveBeenCalledWith('swarmloop', 'f122');
  });

  it('applies the changed lines an event carries for the epic task, reads none again, and ignores the lines of another task', async () => {
    const task = boardBacklog().tasks.find((item) => item.slug === 'f122')!;
    const lines = boardSubtaskLines();
    render(
      <ul>
        <SubtaskRows name="swarmloop" task={task} />
      </ul>,
      {
        wrapper: Wrapper,
      },
    );
    await screen.findByRole('link', { name: lines[0].title });

    const moved = { ...lines[0], title: 'Moved on to checks', step: 'checks' };
    const part = (changed: typeof lines) =>
      rowChanges(changed, (line) => line.runKey, { order: lines.map((line) => line.runKey) });
    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        items: itemsPart({ subtasks: { other: part([{ ...lines[1], title: 'Elsewhere' }]) } }),
      }),
    );
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();

    act(() => receive('backlog', { backlog: 'swarmloop', items: itemsPart({ subtasks: { f122: part([moved]) } }) }));

    expect(await screen.findByRole('link', { name: 'Moved on to checks' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: lines[0].title })).not.toBeInTheDocument();
    expect(getBacklogSubtasks).toHaveBeenCalledTimes(1);
  });
});
