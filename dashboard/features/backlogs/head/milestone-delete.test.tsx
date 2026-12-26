import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { deleteBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, itemsPart, milestone, requirement } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { LiveBridgeProvider } from '../../shell';
import { MilestoneDelete } from './milestone-delete';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ deleteBacklogMilestone: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const scope = overviewScopes()[0];
const block = { ...scope.milestones[2].block, tasks: { ...scope.milestones[2].block.tasks, total: 2 } };
const pickOf = (status: OverviewMilestonePick['status']): OverviewMilestonePick => ({
  number: 2,
  title: 'Reports',
  goal: '',
  status,
  block,
});

function deletion(
  over: { status?: OverviewMilestonePick['status']; owner?: boolean; active?: boolean; pick?: null } = {},
) {
  const { status = 'queued', owner = true, active = true } = over;
  const view = backlogView({
    milestones: [
      ...(active ? [milestone({ number: 1, status: 'active' })] : []),
      milestone({ number: 2, status, title: 'Reports' }),
    ],
    requirements: Array.from({ length: 4 }, (_, index) => requirement({ ref: `M2.R${index + 1}`, milestone: 2 })),
  });
  const onItems = vi.fn();
  const onSelect = vi.fn();
  const { unmount } = render(
    <MilestoneDelete
      view={view}
      block={block}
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
  it('offers Delete to the owner of a proposed and of a queued milestone', () => {
    for (const status of ['proposed', 'queued'] as const) {
      const { unmount } = deletion({ status });
      expect(screen.getByRole('button', { name: 'Delete M2' })).toBeTruthy();
      unmount();
    }
  });

  it('offers no Delete for an active or an accepted milestone, a person who is not the owner, or All milestones', () => {
    for (const over of [
      { status: 'active' as const },
      { status: 'accepted' as const },
      { owner: false },
      { pick: null },
    ]) {
      const { unmount } = deletion(over);
      expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
      unmount();
    }
  });

  it('asks with the tasks and requirements that go with it, and says it cannot be undone', async () => {
    deletion();
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    expect(screen.getByText('Delete M2 · Reports?')).toBeTruthy();
    expect(
      screen.getByText('Deleting M2 also deletes its 2 tasks and 4 requirements. This cannot be undone.'),
    ).toBeTruthy();
  });

  it('deletes the milestone on confirm and picks the active milestone', async () => {
    const { onItems, onSelect } = deletion();
    await userEvent.click(screen.getByRole('button', { name: 'Delete M2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete milestone' }));
    expect(deleteBacklogMilestone).toHaveBeenCalledWith('swarmloop', 2);
    expect(onItems).toHaveBeenCalledWith(itemsPart());
    expect(onSelect).toHaveBeenCalledWith(1);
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
