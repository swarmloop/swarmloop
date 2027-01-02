import { act, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getBacklog,
  getBacklogChat,
  getBacklogDecisions,
  getBacklogFigures,
  getRepositoryMain,
  listBacklogs,
} from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import {
  backlogChatView,
  backlogView,
  itemsPart,
  milestone,
  rowChanges,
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
  getBacklogFigures: vi.fn(),
  getBacklogDecisions: vi.fn(),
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
  const { useSession } = await import('../shell/account/use-session');
  const { useCommandOutcome } = await import('../shell/live/use-command-outcome');
  const { ConfirmDialog } = await import('../shell/confirm-dialog');
  const panel = await import('../shell/side-panel/use-side-panel');
  const { SidePanelProvider } = await import('../shell/side-panel/side-panel');
  const { useBacklogFigures } = await import('../shell/use-backlog-figures');
  const { backlogInPath, useSelectedBacklog } = await import('../shell/use-selected-backlog');
  return {
    ConfirmDialog,
    backlogInPath,
    useSelectedBacklog,
    useBacklogFigures,
    SidePanelProvider,
    useSidePanel: panel.useSidePanel,
    usePanelPage: panel.usePanelPage,
    useOnReconnect,
    useSession,
    useCommandOutcome,
    useLiveMessage: bridge.useLiveMessage,
    useLiveWatch: bridge.useLiveWatch,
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
      <output aria-label="Panel">{panel === null ? 'closed' : panel.kind}</output>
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

/**
 * Renders the Backlog page at the address of a backlog, as its route does: the page reads its backlog from the address.
 * The address is replaced, not pushed, so no history entry is added for the render.
 */
function renderBacklog(name: string) {
  window.history.replaceState(null, '', `/backlogs/${name}`);
  return render(<BacklogScreen />, { wrapper: Wrapper });
}

beforeEach(() => {
  vi.mocked(getBacklog).mockResolvedValue(backlogView());
  vi.mocked(getRepositoryMain).mockRejectedValue(new Error('offline'));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(getBacklogDecisions).mockResolvedValue([]);
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
});

describe('BacklogScreen', () => {
  mediaWidth(1280);

  it('shows the milestone switch, the heading beside the card and the Tasks tab with the three sections', async () => {
    renderBacklog('swarmloop');

    expect(await screen.findByRole('heading', { name: 'One look' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Backlog' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Milestone' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Milestone heading' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Milestone progress' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Repositories' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Tasks/, selected: true })).toBeInTheDocument();
    for (const section of ['RUNNING', 'UP NEXT', 'MERGED']) {
      expect(screen.getByRole('region', { name: section })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /Decisions/ })).not.toBeInTheDocument();
  });

  it('shows the placeholder until the backlog and its figures are read', async () => {
    vi.mocked(getBacklogFigures).mockReturnValue(new Promise(() => {}));
    renderBacklog('swarmloop');

    expect(await screen.findByRole('status', { name: 'Loading the board' })).toBeInTheDocument();
  });

  it('sends the backlog it shows to the default one once the figures no longer list it', async () => {
    window.history.replaceState(null, '', '/backlogs/swarmloop');
    const list = backlogFiguresView();
    vi.mocked(getBacklogFigures).mockResolvedValue({
      ...list,
      backlogs: list.backlogs.filter((entry) => entry.backlog !== 'swarmloop'),
    });
    renderBacklog('swarmloop');

    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs/inshop-crm-legacy-rewrite'));
  });

  it('sends the backlog to the list when the figures hold no backlog', async () => {
    window.history.replaceState(null, '', '/backlogs/swarmloop');
    vi.mocked(getBacklogFigures).mockResolvedValue({ ...backlogFiguresView(), backlogs: [] });
    renderBacklog('swarmloop');

    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs'));
  });

  it('closes the delete confirm of one backlog when the address moves to another, and opens the other with none', async () => {
    vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name }));
    renderBacklog('swarmloop');
    expect(await screen.findByRole('heading', { name: 'One look' })).toBeInTheDocument();
    // Each backlog is read in turn, so the page shows the backlog the address names at every step.
    act(() => window.history.pushState(null, '', '/backlogs/billing'));
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    act(() => window.history.pushState(null, '', '/backlogs/swarmloop'));
    expect(await screen.findByRole('heading', { name: 'One look' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    act(() => window.history.pushState(null, '', '/backlogs/billing'));
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the alert when the figures cannot be read', async () => {
    vi.mocked(getBacklogFigures).mockRejectedValue(new Error('figures are down'));
    renderBacklog('swarmloop');

    expect(await screen.findByRole('alert')).toHaveTextContent('figures are down');
  });

  it('keeps the Planner panel closed when the backlog has tasks', async () => {
    renderBacklog('swarmloop');
    await screen.findByRole('heading', { name: 'One look' });

    expect(screen.getByLabelText('Panel')).toHaveTextContent('closed');
  });

  it('keeps the Planner panel closed when the backlog has tasks but none in the shown milestone', async () => {
    vi.mocked(getBacklog).mockResolvedValue(backlogView({ tasks: [], taskCount: 5, shown: 3 }));
    renderBacklog('swarmloop');
    await screen.findByRole('heading', { name: 'One look' });
    await act(async () => {});

    expect(screen.getByLabelText('Panel')).toHaveTextContent('closed');
  });

  it('opens the Planner panel on the backlog on the first visit when it has no tasks', async () => {
    vi.mocked(getBacklog).mockResolvedValue(backlogView({ tasks: [] }));
    const entries = window.history.length;
    renderBacklog('swarmloop');

    await vi.waitFor(() => expect(screen.getByLabelText('Panel')).toHaveTextContent('planner'));
    expect(window.location.search).toContain('planner=');
    expect(window.history.length).toBe(entries);
  });

  it('does not open the panel again once the person closed it', async () => {
    vi.mocked(getBacklog).mockResolvedValue(backlogView({ tasks: [] }));
    renderBacklog('swarmloop');
    await vi.waitFor(() => expect(screen.getByLabelText('Panel')).toHaveTextContent('planner'));

    await userEvent.click(screen.getByRole('button', { name: 'Close the panel' }));
    act(() => receive('connect'));
    act(() => receive('disconnect'));
    act(() => receive('connect'));
    await vi.waitFor(() => expect(getBacklog).toHaveBeenCalledTimes(2));
    await act(async () => {});

    expect(screen.getByLabelText('Panel')).toHaveTextContent('closed');
  });
});

const CRM = 'inshop-crm-legacy-rewrite';

/** A light backlog of the working one in the figures: an active and a queued milestone, one task. */
const crmView = (over: Partial<ReturnType<typeof backlogView>> = {}) =>
  backlogView({
    name: CRM,
    milestones: [milestone({ number: 1 }), milestone({ number: 2, title: 'Reports', status: 'queued' })],
    tasks: [task({ milestone: 1 })],
    ...over,
  });

describe('BacklogScreen scenario', () => {
  mediaWidth(1280);

  beforeEach(() => {
    window.history.pushState(null, '', `/backlogs/${CRM}`);
  });

  it('follows the milestone word: the heading, the card and the tab count follow the pick', async () => {
    vi.mocked(getBacklog).mockResolvedValue(crmView());
    const user = userEvent.setup({ delay: null });
    renderBacklog(CRM);

    expect(await screen.findByRole('heading', { name: 'Sales pipeline' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${CRM} 45%` })).toBeNull();
    expect(screen.queryByRole('button', { name: 'All backlogs' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ New backlog' })).toBeNull();
    expect(screen.getByText(/of 22 merged/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'M2 · not started' }));

    expect(window.location.search).toBe('?milestone=2');
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByText('Rebuild the monthly reports.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Not started' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Tasks 9' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All milestones' }));

    expect(screen.getByRole('heading', { name: CRM })).toBeInTheDocument();
    expect(screen.queryByText('Rebuild the monthly reports.')).not.toBeInTheDocument();
  });

  it('shows the planner decisions in the Planner chat tab, whose path is a segment', async () => {
    vi.mocked(getBacklog).mockResolvedValue(crmView({ lastDecisionId: 1 }));
    vi.mocked(getBacklogDecisions).mockResolvedValue([
      { id: 1, text: 'Use cards only', who: 'ada', saidBy: 'planner', at: '2026-01-01T10:05:00.000Z' },
    ]);
    const user = userEvent.setup({ delay: null });
    renderBacklog(CRM);
    await screen.findByRole('heading', { name: 'Sales pipeline' });

    await user.click(screen.getByRole('tab', { name: 'Planner chat' }));

    expect(window.location.pathname).toBe(`/backlogs/${CRM}/chat`);
    expect(await screen.findByText('planner decided: Use cards only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Decisions/ })).not.toBeInTheDocument();
  });
});

describe('BacklogScreen with Backlog items', () => {
  mediaWidth(1280);

  beforeEach(() => {
    window.history.pushState(null, '', `/backlogs/${CRM}`);
  });

  const itemsView = () =>
    crmView({
      tasks: [
        task({ slug: 'm1-task', key: 'm1-k', title: 'Milestone one task', milestone: 1, status: 'waiting' }),
        task({ slug: 'open-item', key: 'open-k', title: 'Open item', milestone: null, status: 'waiting', position: 1 }),
        task({
          slug: 'merged-item',
          key: 'merged-k',
          title: 'Merged item',
          milestone: null,
          status: 'merged',
          runKey: 'merged-run',
          mergedAt: '2026-12-01T10:00:00Z',
          position: 2,
        }),
      ],
    });

  /** The figures of the backlogs, the CRM's scope holding the items block the server counted. */
  const figuresWithItems = () => {
    const figures = backlogFiguresView();
    const items = { merged: 1, running: 1, waiting: 2, total: 4 };
    return {
      ...figures,
      backlogs: figures.backlogs.map((entry) =>
        entry.backlog === CRM ? { ...entry, scope: { ...entry.scope, items } } : entry,
      ),
    };
  };

  it('picks Backlog items from its pill: the heading and its sections, with no progress card', async () => {
    vi.mocked(getBacklog).mockResolvedValue(itemsView());
    vi.mocked(getBacklogFigures).mockResolvedValue(figuresWithItems());
    const user = userEvent.setup({ delay: null });
    renderBacklog(CRM);

    // The pill reads the running and waiting tasks of the scope's items block, not the tasks of the view.
    await user.click(await screen.findByRole('button', { name: 'Backlog items 3' }));

    expect(window.location.search).toBe('?milestone=items');
    expect(screen.getByRole('button', { name: 'Backlog items 3' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All milestones' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('heading', { name: 'Backlog items' })).toBeInTheDocument();
    expect(
      screen.getByText('Tasks with no milestone. They start only when you start them or move them into a milestone.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Milestone progress' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Accept M/ })).not.toBeInTheDocument();
    // The heading's count is the scope's total, whatever the view's task list holds.
    expect(screen.getByRole('tab', { name: 'Tasks 4' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'UP NEXT' })).getByText('Open item')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'MERGED' })).getByText('Merged item')).toBeInTheDocument();
    expect(screen.queryByText('Milestone one task')).not.toBeInTheDocument();
  });

  it('stays on Backlog items when a live figures change takes its count to 0', async () => {
    vi.mocked(getBacklog).mockResolvedValue(itemsView());
    const figures = figuresWithItems();
    vi.mocked(getBacklogFigures).mockResolvedValue(figures);
    renderBacklog(CRM);
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Backlog items 3' }));
    expect(screen.getByRole('button', { name: 'Backlog items 3' })).toHaveAttribute('aria-pressed', 'true');

    const crm = figures.backlogs.find((entry) => entry.backlog === CRM);
    if (!crm) throw new Error('the fixture has no CRM backlog');
    const emptied = { ...crm, scope: { ...crm.scope, items: { merged: 0, running: 0, waiting: 0, total: 0 } } };
    act(() =>
      receive('figures', {
        tz: new Date().getTimezoneOffset(),
        part: { changed: { backlogs: [emptied] }, removed: [] },
      }),
    );

    expect(await screen.findByRole('button', { name: 'Backlog items 0' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Backlog items' })).toBeInTheDocument();
  });

  it('always has the Backlog items pill, reading 0 with no loose task, and the word items picks it', async () => {
    window.history.pushState(null, '', `/backlogs/${CRM}?milestone=items`);
    vi.mocked(getBacklog).mockResolvedValue(crmView());
    render(<BacklogScreen />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'Backlog items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Backlog items 0' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Milestone one task')).not.toBeInTheDocument();
  });
});

describe('BacklogsHome', () => {
  it('replaces the URL with the selected backlog, not the first of the list', async () => {
    window.sessionStorage.setItem('selected-backlog', 'billing');
    vi.mocked(listBacklogs).mockResolvedValue([backlogView(), backlogView({ name: 'shop' })].map(summaryOf));
    render(<BacklogsHome />, { wrapper: Wrapper });

    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs/billing'));
  });

  it('shows an empty state with + New backlog when there is none', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([]);
    vi.mocked(getBacklogFigures).mockResolvedValue({ ...backlogFiguresView(), backlogs: [] });
    render(<BacklogsHome />, { wrapper: Wrapper });

    expect(await screen.findByRole('button', { name: '+ New backlog' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('shows the alert when the figures cannot be read, rather than a blank page', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([summaryOf(backlogView())]);
    vi.mocked(getBacklogFigures).mockRejectedValue(new Error('figures are down'));
    render(<BacklogsHome />, { wrapper: Wrapper });

    expect(await screen.findByRole('alert')).toHaveTextContent('figures are down');
  });
});

describe('BacklogScreen with live events', () => {
  mediaWidth(1280);

  it('shows what an event of its backlog changed and reads no page again', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop?milestone=all');
    render(<BacklogScreen />, { wrapper: Wrapper });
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
        }),
      }),
    );

    expect(await screen.findByText('Pay by card or cash')).toBeInTheDocument();
    expect(screen.getByText('Refund')).toBeInTheDocument();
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
    window.history.pushState(null, '', '/backlogs/swarmloop?milestone=all');
    let land: (view: ReturnType<typeof backlogView>) => void = () => undefined;
    vi.mocked(getBacklog).mockReturnValue(new Promise((resolve) => (land = resolve)));
    render(<BacklogScreen />, { wrapper: Wrapper });
    // The board reads its tasks once the figures name the milestone it shows, so the event comes while that read runs.
    await vi.waitFor(() => expect(getBacklog).toHaveBeenCalledTimes(1));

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
    renderBacklog('swarmloop');
    await screen.findByRole('heading', { name: 'One look' });

    act(() => receive('connect'));
    await act(async () => {});
    expect(getBacklog).toHaveBeenCalledTimes(1);

    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await vi.waitFor(() => expect(getBacklog).toHaveBeenCalledTimes(2));
    expect(getBacklogChat).toHaveBeenCalledTimes(2);
  });
});
