import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { boardBacklog, boardSubtaskLines, itemsPart } from '../../../test/fixtures/backlog-fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../../shell';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { SubtaskRows } from './subtask-rows';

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
      { wrapper: QueryWrapper },
    );

    const link = await screen.findByRole('link', { name: lines[0].title });
    expect(link).toHaveAttribute('href', `/runs/${lines[0].runKey}`);
    expect(getBacklogSubtasks).toHaveBeenCalledWith('swarmloop', 'f122');
  });

  it('reads the lines again for an event with the epic task row, and not for another task row', async () => {
    const tasks = boardBacklog().tasks;
    const task = tasks.find((item) => item.slug === 'f122')!;
    render(
      <ul>
        <SubtaskRows name="swarmloop" task={task} />
      </ul>,
      {
        wrapper: ({ children }) => (
          <QueryWrapper>
            <LiveBridgeProvider>{children}</LiveBridgeProvider>
          </QueryWrapper>
        ),
      },
    );
    await screen.findByRole('link', { name: boardSubtaskLines()[0].title });

    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        items: itemsPart({ tasks: [tasks.find((item) => item.slug !== 'f122')!] }),
      }),
    );
    await act(async () => {});
    expect(getBacklogSubtasks).toHaveBeenCalledTimes(1);

    act(() => receive('backlog', { backlog: 'swarmloop', items: itemsPart({ tasks: [task] }) }));
    await vi.waitFor(() => expect(getBacklogSubtasks).toHaveBeenCalledTimes(2));
  });
});
