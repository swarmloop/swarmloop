import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getBacklog,
  getBacklogChat,
  getBacklogDecisions,
  getBacklogFigures,
  listBacklogs,
  runMilestone,
  sendBacklogMessage,
} from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import { backlogFiguresFor } from '../../test/fixtures/backlog-figures-fixtures';
import {
  backlogChatView,
  backlogView,
  chatMessage,
  itemsPart,
  milestone,
  summaryOf,
} from '../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { mediaWidth } from '../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelHost, SidePanelProvider, useSidePanel, usePanelPage } from '../shell';
import { PlannerPanel } from './chat-panel';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogDecisions: vi.fn(),
  getBacklogFigures: vi.fn(),
  sendBacklogMessage: vi.fn(),
  runMilestone: vi.fn(),
  runBacklog: vi.fn(),
  runBacklogTaskNow: vi.fn(),
  resumeBacklogTurn: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({ getSession: vi.fn(), uploadFile: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** A page of the dashboard: it says which backlog and task it belongs to, and can open the planner. */
function Page({ backlog = null, task = null }: { backlog?: string | null; task?: string | null }): React.ReactElement {
  const { openPlanner } = useSidePanel();
  usePanelPage({ backlog, task });
  return <button onClick={() => openPlanner()}>open planner</button>;
}

function show(page: React.ReactElement): () => void {
  return render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          {page}
          <SidePanelHost />
          <PlannerPanel />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  ).unmount;
}

const shop = backlogView({ name: 'shop', owner: 'ada' });
const swarmloop = backlogView({ name: 'swarmloop', owner: 'ada' });
const chats: Record<string, string> = { shop: 'Shop plan', swarmloop: 'Swarmloop plan' };

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor(['shop', 'swarmloop']));
  vi.mocked(listBacklogs).mockResolvedValue([shop, swarmloop].map(summaryOf));
  vi.mocked(getBacklog).mockImplementation((name) => Promise.resolve(name === 'shop' ? shop : swarmloop));
  vi.mocked(getBacklogDecisions).mockResolvedValue([]);
  vi.mocked(getBacklogChat).mockImplementation((name) =>
    Promise.resolve(backlogChatView({ messages: [chatMessage({ text: chats[name] })] })),
  );
});

async function open(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  await user.click(screen.getByText('open planner'));
  return user;
}

describe('PlannerPanel', () => {
  mediaWidth(1280);

  it('opens on the backlog of the board route, with no task chip', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop');
    show(<Page />);
    await open();

    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'swarmloop' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^about /)).not.toBeInTheDocument();
    // The panel reads the backlog with no milestone (no task rows) and the chat on its own.
    expect(getBacklog).toHaveBeenCalledWith('swarmloop', null);
    expect(getBacklogChat).toHaveBeenCalledWith('swarmloop');
  });

  it('shows what the planner decided among the messages', async () => {
    vi.mocked(getBacklogDecisions).mockResolvedValue([
      { id: 1, text: 'Use cards only', who: 'ada', saidBy: 'planner', at: '2026-01-01T10:05:00.000Z' },
    ]);
    window.history.pushState(null, '', '/backlogs/swarmloop');
    show(<Page />);
    await open();

    expect(await screen.findByText('planner decided: Use cards only')).toBeInTheDocument();
    expect(getBacklogDecisions).toHaveBeenCalledWith('swarmloop');
  });

  it("opens on a task's page and on a run page of the same backlog on one conversation, each with its chip", async () => {
    const unmount = show(<Page backlog="shop" task="b04" />);
    await open();
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(screen.getByText('about b04')).toBeInTheDocument();
    unmount();

    show(<Page backlog="shop" task="b05" />);
    await open();
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(screen.getByText('about b05')).toBeInTheDocument();
  });

  it('sends About <slug>: <text> from a run page of a task', async () => {
    vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
    show(<Page backlog="shop" task="b04" />);
    const user = await open();
    await screen.findByText('Shop plan');

    await user.type(screen.getByRole('textbox', { name: 'Message to the planner' }), 'Split it');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(sendBacklogMessage).toHaveBeenCalledWith('shop', 'About b04: Split it', [], expect.any(String)),
    );
  });

  it('opens on the first backlog from a screen of no backlog when none was chosen', async () => {
    show(<Page />);
    await open();
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(screen.queryByText('about b04')).not.toBeInTheDocument();
  });

  it('opens on the selected backlog and the task chip the URL names, whatever the planner word names', async () => {
    window.history.pushState(null, '', '/?planner=swarmloop&about=b07');
    show(<Page />);

    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(screen.getByText('about b07')).toBeInTheDocument();
  });

  it('opens on the backlog the in word names, not on the one an old planner word names', async () => {
    window.history.pushState(null, '', '/?in=swarmloop&planner=shop');
    show(<Page />);

    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    expect(screen.queryByText('Shop plan')).not.toBeInTheDocument();
  });

  it('has no Backlog switch: the header picks the backlog the panel talks to', async () => {
    show(<Page backlog="shop" task="b04" />);
    await open();
    await screen.findByText('Shop plan');

    expect(screen.queryByRole('combobox', { name: 'Backlog' })).not.toBeInTheDocument();
  });

  it('shows the busy box, not the no-backlog text, on a run whose backlog is not known yet', async () => {
    window.history.pushState(null, '', '/runs/crm-1?planner=');
    show(<Page />);
    const dialog = await screen.findByRole('dialog', { name: 'Planner' });

    expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(within(dialog).queryByText('There is no backlog to talk to yet.')).not.toBeInTheDocument();
  });

  it('says there is no backlog when the loaded list is empty', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([]);
    vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor([]));
    show(<Page />);
    await open();

    expect(await screen.findByText('There is no backlog to talk to yet.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No backlog' })).not.toBeInTheDocument();
  });

  it("keeps the owner's start buttons under a message that offers a milestone", async () => {
    const proposed = backlogView({
      name: 'shop',
      owner: 'ada',
      milestones: [milestone({ number: 1, status: 'proposed' })],
      tasks: [],
    });
    vi.mocked(getBacklog).mockResolvedValue(proposed);
    vi.mocked(listBacklogs).mockResolvedValue([summaryOf(proposed)]);
    vi.mocked(getBacklogChat).mockResolvedValue(
      backlogChatView({
        messages: [chatMessage({ author: 'planner', text: 'It is ready.', offers: [{ milestone: 1 }] })],
      }),
    );
    vi.mocked(runMilestone).mockResolvedValue(itemsPart());
    show(<Page backlog="shop" />);
    const user = await open();

    await user.click(await screen.findByRole('button', { name: 'Run M1' }));

    expect(runMilestone).toHaveBeenCalledWith('shop', 1);
  });

  it('keeps the text typed for each backlog with that backlog, and sends it to the backlog shown', async () => {
    window.history.pushState(null, '', '/');
    vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
    show(<Page backlog="shop" />);
    const user = await open();
    await screen.findByText('Shop plan');
    const box = (): HTMLElement => screen.getByRole('textbox', { name: 'Message to the planner' });
    const select = (name: string): void => act(() => window.history.pushState(null, '', `/?in=${name}&planner=`));

    fireEvent.change(box(), { target: { value: 'Plan the shop' } });
    select('swarmloop');
    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    expect(box()).toHaveValue('');

    select('shop');
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(box()).toHaveValue('Plan the shop');

    await user.click(screen.getByRole('button', { name: 'Close panel' }));
    await user.click(screen.getByText('open planner'));
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(box()).toHaveValue('Plan the shop');

    select('swarmloop');
    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    await user.type(box(), 'Ship it');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(sendBacklogMessage).toHaveBeenCalledWith('swarmloop', 'Ship it', [], expect.any(String)),
    );
    expect(sendBacklogMessage).toHaveBeenCalledTimes(1);
    select('shop');
    expect(await screen.findByText('Shop plan')).toBeInTheDocument();
    expect(box()).toHaveValue('Plan the shop');
  });
});

describe('PlannerPanel task chip', () => {
  mediaWidth(1280);

  it('drops the chip of a task of the other backlog when the selected backlog changes, without a new entry', async () => {
    window.history.pushState(null, '', '/?planner=&about=b04');
    show(<Page />);
    expect(await screen.findByText('about b04')).toBeInTheDocument();
    const entries = window.history.length;

    act(() => window.history.pushState(null, '', '/?in=swarmloop&planner=&about=b04'));

    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('about b04')).not.toBeInTheDocument());
    expect(window.location.search).toBe('?in=swarmloop&planner=');
    expect(window.history.length).toBe(entries + 1);
  });

  it("keeps the chip of the page's own task when the selected backlog changes", async () => {
    window.history.pushState(null, '', '/?planner=&about=b04');
    show(<Page backlog="shop" task="b04" />);
    expect(await screen.findByText('about b04')).toBeInTheDocument();

    act(() => window.history.pushState(null, '', '/?in=swarmloop&planner=&about=b04'));

    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    expect(screen.getByText('about b04')).toBeInTheDocument();
  });

  it('keeps a chip that names another task when the selected backlog changes', async () => {
    window.history.pushState(null, '', '/?planner=&about=b04');
    show(<Page />);
    expect(await screen.findByText('about b04')).toBeInTheDocument();

    act(() => window.history.pushState(null, '', '/?in=swarmloop&planner=&about=b09'));

    expect(await screen.findByText('Swarmloop plan')).toBeInTheDocument();
    expect(screen.getByText('about b09')).toBeInTheDocument();
    expect(window.location.search).toBe('?in=swarmloop&planner=&about=b09');
  });
});

describe('PlannerPanel on a phone', () => {
  mediaWidth(375);

  it('is a full-screen sheet that the back gesture closes', async () => {
    show(<Page backlog="shop" />);
    await open();
    const sheet = await screen.findByRole('dialog', { name: 'Planner' });
    expect(await within(sheet).findByText('Shop plan')).toBeInTheDocument();

    act(() => window.history.back());

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Planner' })).not.toBeInTheDocument());
  });
});
