import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { deleteBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, itemsPart, milestone } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { LiveBridgeProvider } from '../../shell';
import { MilestoneDelete } from './milestone-delete';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ deleteBacklogMilestone: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const scope = overviewScopes()[0];
const block = { ...scope.milestones[2].block, tasks: { ...scope.milestones[2].block.tasks, total: 2 } };
const unstarted = { ...block, time: { ...block.time, startedAt: null } };
const pickOf = (status: OverviewMilestonePick['status']): OverviewMilestonePick => ({
  number: 2,
  title: 'Reports',
  goal: '',
  status,
  block: unstarted,
});

function deletion(
  over: {
    status?: OverviewMilestonePick['status'];
    owner?: boolean;
    active?: boolean;
    pick?: null;
    queued?: number[];
  } = {},
) {
  const { status = 'queued', owner = true, active = true, queued = [] } = over;
  const view = backlogView({
    milestones: [
      ...(active ? [milestone({ number: 1, status: 'active' })] : []),
      milestone({ number: 2, status, title: 'Reports' }),
      ...queued.map((number) => milestone({ number, status: 'queued' })),
    ],
  });
  const onItems = vi.fn();
  const onSelect = vi.fn();
  const { unmount } = render(
    <MilestoneDelete
      view={view}
      block={unstarted}
      pick={'pick' in over ? over.pick! : pickOf(status)}
      owner={owner}
      onItems={onItems}
      onSelect={onSelect}
    />,
    { wrapper: LiveBridgeProvider },
  );
  return { onItems, onSelect, unmount };
}

beforeEach(() => {
  vi.mocked(deleteBacklogMilestone).mockResolvedValue(itemsPart());
});

describe('MilestoneDelete', () => {
  it('offers Delete to the owner of a queued and of an unstarted active milestone', () => {
    for (const status of ['queued', 'active'] as const) {
      const { unmount } = deletion({ status });
      expect(screen.getByRole('button', { name: 'Delete M2' })).toBeTruthy();
      unmount();
    }
  });

  it('offers no Delete for a started or an accepted milestone, a person who is not the owner, or All milestones', () => {
    for (const over of [{ status: 'accepted' as const }, { owner: false }, { pick: null }]) {
      const { unmount } = deletion(over);
      expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
      unmount();
    }
  });

  it('offers no Delete for an active milestone that has started', () => {
    const started = {
      ...pickOf('active'),
      block: { ...block, time: { ...block.time, startedAt: '2026-01-01T10:00:00.000Z' } },
    };
    render(
      <MilestoneDelete
        view={backlogView()}
        block={started.block}
        pick={started}
        owner
        onItems={vi.fn()}
        onSelect={vi.fn()}
      />,
      { wrapper: LiveBridgeProvider },
    );
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });

  it('asks with the tasks that go with it, and says it cannot be undone', async () => {
    deletion();
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    expect(screen.getByText('Delete M2 · Reports?')).toBeTruthy();
    expect(screen.getByText('Deleting M2 also deletes its 2 tasks. This cannot be undone.')).toBeTruthy();
  });

  it('deletes the milestone on confirm and picks the active milestone', async () => {
    const { onItems, onSelect } = deletion();
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete milestone' }));
    expect(deleteBacklogMilestone).toHaveBeenCalledWith('swarmloop', 2);
    expect(onItems).toHaveBeenCalledWith(itemsPart());
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('picks the milestone the delete made active, which the view held before it still has queued', async () => {
    const started = itemsPart({
      milestones: { changed: [milestone({ number: 3, status: 'active' })], removed: ['2'], order: ['3', '1'] },
    });
    vi.mocked(deleteBacklogMilestone).mockResolvedValue(started);
    const { onSelect } = deletion({ status: 'active', active: false, queued: [3] });
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete milestone' }));
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it('picks All milestones when no milestone is active', async () => {
    const { onSelect } = deletion({ active: false });
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete milestone' }));
    expect(onSelect).toHaveBeenCalledWith('all');
  });

  it('shows a refusal in the dialog and picks nothing', async () => {
    vi.mocked(deleteBacklogMilestone).mockRejectedValue(new Error('M2 cannot be deleted: one has started'));
    const { onSelect } = deletion();
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete milestone' }));
    expect(await screen.findByText('M2 cannot be deleted: one has started')).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
