import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { boardBacklog, boardSubtaskLines } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { SubtaskRows } from './subtask-rows';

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
});
