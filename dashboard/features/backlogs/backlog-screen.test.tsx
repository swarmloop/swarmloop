import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getBacklog,
  getBacklogChat,
  getBacklogDecisions,
  getBacklogSubtasks,
  getBacklogTask,
  getRepositoryMain,
  listBacklogs,
} from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import {
  backlogChatView,
  backlogView,
  boardBacklog,
  itemsPart,
  rowChanges,
  milestone,
  summaryOf,
  task,
} from '../../test/fixtures/backlog-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { mediaWidth } from '../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelProvider, useSidePanel } from '../shell';
import { BacklogScreen } from './backlog-screen';
import { BacklogsHome } from './home';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogTask: vi.fn(),
  getBacklogDecisions: vi.fn(),
  getBacklogSubtasks: vi.fn(),
  listBacklogs: vi.fn(),
  createBacklog: vi.fn(),
  getRepositoryMain: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({
  getSession: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  refreshRemote: vi.fn(),
  getCommand: vi.fn(),
  createRepository: vi.fn(),
}));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());
vi.mock('../shell', async () => {
  const bridge = await import('../shell/use-live-bridge');
  const { useOnReconnect } = await import('../shell/live/use-on-reconnect');
  const { useCommandOutcome } = await import('../shell/live/use-command-outcome');
  const { ConfirmDialog } = await import('../shell/confirm-dialog');
  const panel = await import('../shell/side-panel/use-side-panel');
  const { SidePanelProvider } = await import('../shell/side-panel/side-panel');
  return {
    ConfirmDialog,
    SidePanelProvider,
    useSidePanel: panel.useSidePanel,
    usePanelPage: panel.usePanelPage,
    useOnReconnect,
    useCommandOutcome,
    useCommandEnds: bridge.useCommandEnds,
    LiveBridgeProvider: bridge.LiveBridgeProvider,
    useLiveBridge: bridge.useLiveBridge,
    useBacklogEvents: bridge.useBacklogEvents,
  };
});

/** Says which panel is open and offers the person's way to close it. */
function PanelProbe() {
  const { panel, close } = useSidePanel();
  return (
    <>
      <output aria-label="Panel">
        {panel === null ? 'closed' : `${panel.kind}:${panel.kind === 'planner' ? panel.backlog : ''}`}
      </output>
      <button onClick={close}>Close the panel</button>
    </>
  );
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          {children}
          <PanelProbe />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(getBacklog).mockResolvedValue(backlogView());
  vi.mocked(getRepositoryMain).mockRejectedValue(new Error('offline'));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
});

describe('BacklogScreen', () => {
  mediaWidth(1280);

  it('shows the board under the header, with the requirements and the decisions folded below it', async () => {
    vi.mocked(getBacklog).mockResolvedValue(boardBacklog());
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'swarmloop' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Board' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Requirements (9)' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'Decisions (1)' })).toBeInTheDocument();
    expect(getBacklogTask).not.toHaveBeenCalled();
    expect(getBacklogDecisions).not.toHaveBeenCalled();
    expect(getBacklogSubtasks).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Chat' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('shows the layout of the table with placeholders until the backlog is read', async () => {
    vi.mocked(getBacklog).mockReturnValue(new Promise(() => {}));
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });

    expect(await screen.findByRole('status', { name: 'Loading the board' })).toBeInTheDocument();
  });

  it('keeps the Planner panel closed when the backlog has tasks', async () => {
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'swarmloop' });

    expect(screen.getByLabelText('Panel')).toHaveTextContent('closed');
  });

  it('opens the Planner panel on the backlog on the first visit when it has no tasks', async () => {
    vi.mocked(getBacklog).mockResolvedValue(backlogView({ tasks: [] }));
    const entries = window.history.length;
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });

    await vi.waitFor(() => expect(screen.getByLabelText('Panel')).toHaveTextContent('planner:swarmloop'));
    expect(window.location.search).toContain('planner=swarmloop');
    expect(window.history.length).toBe(entries);
  });

  it('does not open the panel again once the person closed it', async () => {
    vi.mocked(getBacklog).mockResolvedValue(backlogView({ tasks: [] }));
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });
    await vi.waitFor(() => expect(screen.getByLabelText('Panel')).toHaveTextContent('planner:swarmloop'));

    await userEvent.click(screen.getByRole('button', { name: 'Close the panel' }));
    act(() => receive('connect'));
    act(() => receive('disconnect'));
    act(() => receive('connect'));
    await vi.waitFor(() => expect(getBacklog).toHaveBeenCalledTimes(2));
    await act(async () => {});

    expect(screen.getByLabelText('Panel')).toHaveTextContent('closed');
  });
});

describe('BacklogsHome', () => {
  it('replaces the URL with the first backlog', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([backlogView(), backlogView({ name: 'shop' })].map(summaryOf));
    render(<BacklogsHome />, { wrapper: Wrapper });

    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs/swarmloop'));
  });

  it('shows an empty state with + New backlog when there is none', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([]);
    render(<BacklogsHome />, { wrapper: Wrapper });

    expect(await screen.findByRole('button', { name: '+ New backlog' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });
});

describe('BacklogScreen with live events', () => {
  mediaWidth(1280);

  it('shows what an event of its backlog changed and reads no page again', async () => {
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'swarmloop' });

    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        items: itemsPart({
          tasks: rowChanges(
            [
              task({ title: 'Pay by card or cash' }),
              task({ slug: 'refund', key: 'refund-1', title: 'Refund', position: 1 }),
            ],
            (row) => row.slug,
          ),
          milestones: rowChanges([milestone({ title: 'Checkout and refunds' })], (row) => String(row.number)),
        }),
      }),
    );

    expect(await screen.findByText('Pay by card or cash')).toBeInTheDocument();
    expect(screen.getByText('Refund')).toBeInTheDocument();
    expect(screen.getByText(/Checkout and refunds/)).toBeInTheDocument();
    act(() =>
      receive('backlog', {
        backlog: 'shop',
        items: itemsPart({ tasks: rowChanges([task({ title: 'Elsewhere' })], (row) => row.slug) }),
      }),
    );
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
    expect(getBacklog).toHaveBeenCalledTimes(1);
    expect(getBacklogChat).toHaveBeenCalledTimes(1);
  });

  it('applies an event that arrives while the first read is still running, after it lands', async () => {
    let land: (view: ReturnType<typeof backlogView>) => void = () => undefined;
    vi.mocked(getBacklog).mockReturnValue(new Promise((resolve) => (land = resolve)));
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });

    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        items: itemsPart({
          tasks: rowChanges([task({ title: 'Pay by cash' })], (row) => row.slug),
          milestones: rowChanges([milestone()], (row) => String(row.number)),
        }),
      }),
    );
    await act(async () => land(backlogView()));

    expect(await screen.findByText('Pay by cash')).toBeInTheDocument();
    expect(getBacklog).toHaveBeenCalledTimes(1);
  });
});

describe('BacklogScreen after a reconnect', () => {
  mediaWidth(1280);

  it('reads the backlog and its chat again, and nothing extra on the first connect', async () => {
    render(<BacklogScreen name="swarmloop" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'swarmloop' });

    act(() => receive('connect'));
    await act(async () => {});
    expect(getBacklog).toHaveBeenCalledTimes(1);

    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await vi.waitFor(() => expect(getBacklog).toHaveBeenCalledTimes(2));
    expect(getBacklogChat).toHaveBeenCalledTimes(2);
  });
});
