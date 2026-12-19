import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listProjects, listRemote } from '../../../lib/endpoints/endpoints';
import { getBacklogFigures } from '../../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../../shell';
import { BacklogList } from './backlog-list';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn(), createBacklog: vi.fn() }));
vi.mock('../../../lib/endpoints/endpoints', () => ({
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  refreshRemote: vi.fn(),
  getCommand: vi.fn(),
  createRepository: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../shell', async () => {
  const bridge = await import('../../shell/use-live-bridge');
  const { useOnReconnect } = await import('../../shell/live/use-on-reconnect');
  const { useCommandOutcome } = await import('../../shell/live/use-command-outcome');
  const { useBacklogFigures } = await import('../../shell/use-backlog-figures');
  return {
    useBacklogFigures,
    LiveBridgeProvider: bridge.LiveBridgeProvider,
    useLiveBridge: bridge.useLiveBridge,
    useBacklogEvents: bridge.useBacklogEvents,
    useCommandEnds: bridge.useCommandEnds,
    useOnReconnect,
    useCommandOutcome,
  };
});

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
});

describe('BacklogList', () => {
  it('shows the Backlogs count and three groups with their counts in order', async () => {
    render(<BacklogList selected="billing" />, { wrapper: Wrapper });

    const heading = await screen.findByRole('heading', { name: 'Backlogs 3' });
    expect(heading).toBeInTheDocument();
    const groups = screen.getAllByRole('region').map((group) => group.getAttribute('aria-label'));
    expect(groups).toEqual(['Working', 'Not started', 'Done']);
    const working = screen.getByRole('region', { name: 'Working' });
    expect(working).toHaveTextContent('Working 1');
    expect(within(working).getByRole('link', { name: /inshop-crm-legacy-rewrite/ })).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Not started' })).getByRole('link', { name: /billing/ }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByRole('link', { name: /swarmloop/ }),
    ).toBeInTheDocument();
  });

  it('marks the open backlog and goes to another on click, telling the shell', async () => {
    const picked = vi.fn();
    render(<BacklogList selected="billing" onPick={picked} />, { wrapper: Wrapper });

    const open = await screen.findByRole('link', { name: /billing/ });
    expect(open).toHaveAttribute('aria-current', 'page');
    const other = screen.getByRole('link', { name: /swarmloop/ });
    expect(other).not.toHaveAttribute('aria-current');
    expect(other).toHaveAttribute('href', '/backlogs/swarmloop');
    await userEvent.click(other);
    expect(picked).toHaveBeenCalled();
  });

  it('opens the new-backlog dialog from + New', async () => {
    render(<BacklogList selected="billing" />, { wrapper: Wrapper });

    expect(await screen.findByRole('button', { name: '+ New' })).toHaveClass('MuiButton-outlined');
    await userEvent.click(screen.getByRole('button', { name: '+ New' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('leaves out an empty group and shows the error when the read fails', async () => {
    vi.mocked(getBacklogFigures).mockRejectedValue(new Error('server is down'));
    render(<BacklogList selected="billing" />, { wrapper: Wrapper });

    expect(await screen.findByRole('alert')).toHaveTextContent('server is down');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('reads the figures again after a reconnect', async () => {
    render(<BacklogList selected="billing" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: /billing/ });

    act(() => receive('connect'));
    vi.mocked(getBacklogFigures).mockResolvedValue({ ...backlogFiguresView(), backlogs: [] });
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    expect(await screen.findByRole('heading', { name: 'Backlogs 0' })).toBeInTheDocument();
  });
});
