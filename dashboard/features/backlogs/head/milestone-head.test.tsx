import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { deleteBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { backlogChatView, backlogView, milestone, task } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider, SidePanelProvider } from '../../shell';
import { MilestoneHead } from './milestone-head';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  deleteBacklog: vi.fn(),
  deleteBacklogMilestone: vi.fn(),
  getBacklogFigures: vi.fn(),
  pauseBacklog: vi.fn(),
  unpauseBacklog: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const scope = overviewScopes()[0];
const [, active, queued] = scope.milestones;
const view = backlogView({
  milestones: [milestone({ number: 1 }), milestone({ number: 2, status: 'queued' })],
  tasks: [
    task({
      slug: 'task-4',
      title: 'Task 4',
      milestone: active.number,
      status: 'merged',
      runKey: 'run-task-4',
      mergedAt: '2026-01-04T10:00:00.000Z',
    }),
  ],
});

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>{children}</SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

function head(over: { pick?: OverviewMilestonePick | null; owner?: boolean; itemsPicked?: boolean; merged?: boolean }) {
  const { pick = active, owner = true, itemsPicked = false, merged = true } = over;
  const shown = merged ? view : backlogView({ ...view, tasks: [] });
  return render(
    <MilestoneHead
      view={shown}
      scope={scope}
      chat={backlogChatView()}
      pick={pick}
      owner={owner}
      login="ada"
      onItems={vi.fn()}
      items={{ merged: 0, running: 0, waiting: 0, total: 0 }}
      itemsPicked={itemsPicked}
      onSelect={vi.fn()}
    />,
    { wrapper: Wrapper },
  );
}

const card = () => screen.getByRole('region', { name: 'Milestone progress' });

beforeEach(() => vi.mocked(deleteBacklog).mockReset());

describe('MilestoneHead', () => {
  it('reads a pause and a resume from the scope of one change: the card word and the Pause and Resume buttons', () => {
    const { rerender } = head({});
    const again = (paused: boolean) =>
      rerender(
        <MilestoneHead
          view={view}
          scope={{ ...scope, paused }}
          chat={backlogChatView()}
          pick={active}
          owner
          login="ada"
          onItems={vi.fn()}
          items={{ merged: 0, running: 0, waiting: 0, total: 0 }}
          itemsPicked={false}
          onSelect={vi.fn()}
        />,
      );
    expect(within(card()).getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    again(true);
    expect(within(card()).getByRole('heading', { name: 'Paused' })).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(card()).queryByRole('button', { name: 'Pause' })).toBeNull();

    again(false);
    expect(within(card()).getByRole('heading', { name: 'In progress' })).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  const picks: [string, OverviewMilestonePick | null][] = [
    ['an active milestone', active],
    ['a queued milestone', { ...queued, status: 'queued' }],
    ['a finished milestone', { ...active, status: 'accepted' }],
    ['All milestones', null],
  ];

  it.each(picks)('gives the owner one Delete backlog in the card, last of its buttons, for %s', (_name, pick) => {
    head({ pick });
    const inCard = within(card()).getAllByRole('button', { name: 'Delete backlog' });
    expect(inCard).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Delete backlog' })).toHaveLength(1);
    const buttons = within(card()).getAllByRole('button');
    expect(buttons.at(-1)).toBe(inCard[0]);
  });

  it('gives another person no Delete backlog', () => {
    head({ owner: false });
    expect(screen.queryByRole('button', { name: 'Delete backlog' })).toBeNull();
  });

  it('puts the newest report link in the card for the owner and for another person', () => {
    const { unmount } = head({});
    const link = within(card()).getByRole('link', { name: 'Newest report of Task 4' });
    expect(link).toHaveAttribute('href', '/runs/run-task-4/reports');
    unmount();
    head({ owner: false });
    expect(within(card()).getByRole('link', { name: 'Newest report of Task 4' })).toBeInTheDocument();
  });

  it('shows no link while no task has merged', () => {
    head({ merged: false });
    expect(screen.queryByRole('link', { name: /^Newest report of/ })).toBeNull();
  });

  it('draws no card, no Delete backlog and no link while Backlog items is picked', () => {
    head({ itemsPicked: true });
    expect(screen.queryByRole('region', { name: 'Milestone progress' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete backlog' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Newest report of/ })).toBeNull();
  });

  it('opens the confirm on a press and deletes nothing', async () => {
    head({});
    await userEvent.click(within(card()).getByRole('button', { name: 'Delete backlog' }));
    expect(screen.getByText('Delete backlog swarmloop?')).toBeInTheDocument();
    expect(deleteBacklog).not.toHaveBeenCalled();
  });
});
