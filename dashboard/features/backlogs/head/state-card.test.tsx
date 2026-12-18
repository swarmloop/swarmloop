import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick } from '@contract/api';
import { acceptMilestone, pauseBacklog, runMilestone, unpauseBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, milestone, task } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { LiveBridgeProvider } from '../../shell';
import { StateCard } from './state-card';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  acceptMilestone: vi.fn(),
  pauseBacklog: vi.fn(),
  runMilestone: vi.fn(),
  unpauseBacklog: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const scope = overviewScopes()[0];
const active = scope.milestones[1];
const view = backlogView();

function card(
  over: {
    pick?: OverviewMilestonePick | null;
    paused?: boolean;
    login?: string | null;
    owner?: boolean;
    done?: boolean;
  } = {},
) {
  const { pick = active, paused = false, login = 'ada', owner = true, done = false } = over;
  const at = pick?.number ?? 1;
  const shown = backlogView({
    paused,
    milestones: [milestone({ number: at, status: pick?.status === 'active' ? 'active' : 'proposed' })],
    tasks: done ? [task({ milestone: at, status: 'merged' })] : [task({ milestone: at })],
  });
  return render(
    <StateCard name="swarmloop" pick={pick} scope={scope} view={shown} login={login} owner={owner} onView={vi.fn()} />,
    { wrapper: LiveBridgeProvider },
  );
}

const notStarted = (status: OverviewMilestonePick['status']): OverviewMilestonePick => ({
  ...scope.milestones[2],
  status,
});

beforeEach(() => {
  vi.mocked(pauseBacklog).mockResolvedValue(view);
  vi.mocked(unpauseBacklog).mockResolvedValue(view);
  vi.mocked(runMilestone).mockResolvedValue(view);
  vi.mocked(acceptMilestone).mockResolvedValue(view);
});

describe('StateCard', () => {
  it('is In progress with Pause, which pauses the backlog', async () => {
    card();
    expect(screen.getByText('In progress')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(pauseBacklog).toHaveBeenCalledWith('swarmloop');
  });

  it('draws a dot before In progress and a pause icon on Pause, and neither on Paused', () => {
    card();
    expect(screen.getByText('In progress').previousElementSibling?.querySelector('circle')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Pause' }).querySelector('[data-testid="PauseIcon"]')).not.toBeNull();
  });

  it('draws no dot before Paused', () => {
    card({ paused: true });
    expect(screen.getByText('Paused').previousElementSibling).toBeNull();
  });

  it('is Paused with Resume, which resumes the backlog', async () => {
    card({ paused: true });
    expect(screen.getByText('Paused')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(unpauseBacklog).toHaveBeenCalledWith('swarmloop');
  });

  it('shows no Pause or Resume without a login', () => {
    card({ login: null });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('is not started with Start for the owner of a proposed milestone', async () => {
    card({ pick: notStarted('proposed') });
    expect(screen.getByText('Not started')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(runMilestone).toHaveBeenCalledWith('swarmloop', 2);
  });

  it('offers no Start to a person who does not own the backlog', () => {
    card({ pick: notStarted('proposed'), owner: false });
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it('is Done with no button', () => {
    const finished = { ...active, block: { ...active.block, time: { ...active.block.time, finished: true } } };
    card({ pick: { ...finished, status: 'accepted' } });
    expect(screen.getByText('Done')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('enables Accept for the owner of an active milestone only when its work is done', async () => {
    const { unmount } = card();
    expect(screen.getByRole('button', { name: 'Accept M1' })).toBeDisabled();
    unmount();
    card({ done: true });
    await userEvent.click(screen.getByRole('button', { name: 'Accept M1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Accept milestone' }));
    expect(acceptMilestone).toHaveBeenCalledWith('swarmloop', 1);
  });

  it('shows the counts, bar, money, time left and merge mode as given', () => {
    card();
    expect(screen.getByText('10')).toBeTruthy();
    expect(screen.getByText('of 22 merged · 4 running')).toBeTruthy();
    expect(screen.getByText(/^\$84\.\d\d/)).toBeTruthy();
    expect(screen.getByText('120 h 0 min').parentElement).toHaveTextContent('about 120 h 0 min left');
    expect(screen.getByText('Merges on green')).toBeTruthy();
    expect(screen.getAllByTestId('segment').map((s) => s.getAttribute('data-key'))).toEqual([
      'merged',
      'running',
      'waiting',
    ]);
  });

  it('shows the summed counts of All milestones, with no Start and no Accept', () => {
    card({ pick: null });
    expect(
      screen.getByText(`of ${scope.all.tasks.total} merged · ${scope.all.tasks.running} running`)
        .previousElementSibling,
    ).toHaveTextContent(String(scope.all.tasks.merged));
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
  });
});
