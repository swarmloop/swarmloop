import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewBlock, OverviewMilestonePick } from '@contract/api';
import { pauseBacklog, unpauseBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, itemsPart, milestone, task } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { LiveBridgeProvider } from '../../shell';
import { MilestoneActions } from './milestone-actions';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  deleteBacklogMilestone: vi.fn(),
  pauseBacklog: vi.fn(),
  unpauseBacklog: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const scope = overviewScopes()[0];
const active = scope.milestones[1];

function actions(
  over: {
    pick?: OverviewMilestonePick | null;
    paused?: boolean;
    login?: string | null;
    owner?: boolean;
    done?: boolean;
    block?: OverviewBlock;
  } = {},
) {
  const { pick = active, paused = false, login = 'ada', owner = true, done = false, block = active.block } = over;
  const at = pick?.number ?? 1;
  const shown = backlogView({
    milestones: [milestone({ number: at, status: pick?.status === 'queued' ? 'queued' : 'active' })],
    tasks: done ? [task({ milestone: at, status: 'merged' })] : [task({ milestone: at })],
  });
  return render(
    <MilestoneActions
      view={shown}
      paused={paused}
      block={block}
      pick={pick}
      login={login}
      owner={owner}
      onItems={vi.fn()}
      onSelect={vi.fn()}
    />,
    {
      wrapper: LiveBridgeProvider,
    },
  );
}

const queued: OverviewMilestonePick = { ...scope.milestones[2], status: 'queued' };

beforeEach(() => {
  vi.mocked(pauseBacklog).mockResolvedValue(itemsPart());
  vi.mocked(unpauseBacklog).mockResolvedValue(itemsPart());
});

describe('MilestoneActions', () => {
  it('offers Pause with its icon while the work moves, and Pause pauses the backlog', async () => {
    actions();
    const pause = screen.getByRole('button', { name: 'Pause' });
    expect(pause.querySelector('[data-testid="PauseIcon"]')).not.toBeNull();
    await userEvent.click(pause);
    expect(pauseBacklog).toHaveBeenCalledWith('swarmloop');
  });

  it('offers Resume, which resumes the backlog, when it is paused', async () => {
    actions({ paused: true });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(unpauseBacklog).toHaveBeenCalledWith('swarmloop');
  });

  it('offers no Pause when the card says Done or Not started, though the milestone is active', () => {
    const finished = { ...active.block, time: { ...active.block.time, finished: true } };
    const { unmount } = actions({ block: finished });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    unmount();
    actions({ block: { ...active.block, time: { ...active.block.time, startedAt: null } } });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('offers Pause for All milestones when one is active', () => {
    actions({ pick: null });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('shows no Pause or Resume without a login', () => {
    const { unmount } = actions({ login: null });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    unmount();
    actions({ login: null, paused: true });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('offers no Start, and Delete to the owner of a queued milestone', () => {
    actions({ pick: queued, block: { ...queued.block, time: { ...queued.block.time, startedAt: null } } });
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete M2' })).toBeTruthy();
  });

  it('offers Delete of the active milestone only while it has not started', () => {
    const unstarted = { ...active.block, time: { ...active.block.time, startedAt: null } };
    const { unmount } = actions({ block: unstarted });
    expect(screen.getByRole('button', { name: `Delete M${active.number}` })).toBeTruthy();
    unmount();
    actions();
    expect(screen.queryByRole('button', { name: `Delete M${active.number}` })).toBeNull();
  });

  it('offers no Delete to a person who does not own the backlog', () => {
    actions({
      pick: queued,
      owner: false,
      block: { ...queued.block, time: { ...queued.block.time, startedAt: null } },
    });
    expect(screen.queryByRole('button', { name: 'Delete M2' })).toBeNull();
  });

  it('shows the failure of an action', async () => {
    vi.mocked(pauseBacklog).mockRejectedValue(new Error('The backlog is busy.'));
    actions();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The backlog is busy.');
  });

  it('offers no Accept to the owner of an active milestone whose work is done: the planner accepts it', () => {
    actions({ done: true });
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('offers no Start for All milestones', () => {
    actions({ pick: null });
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });
});
