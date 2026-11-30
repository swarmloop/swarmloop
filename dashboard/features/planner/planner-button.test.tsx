import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { usePathname } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklog, getBacklogChat, listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/fake-socket';
import { backlogChatView, backlogView, chatMessage } from '../../test/backlog-fixtures';
import { QueryWrapper } from '../../test/query-wrapper';
import { mediaWidth } from '../../test/viewport';
import { useBacklog } from '../backlogs';
import { LiveBridgeProvider, SidePanelProvider, useSidePanel } from '../shell';
import { PlannerButton } from './planner-button';
import { usePlannerTarget } from './use-planner-dot';

vi.mock('next/navigation', () => ({ usePathname: vi.fn() }));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({ getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/fake-socket')).fakeLive());

const OLD = '2026-11-30T10:00:00.000Z';
const NEW = '2026-11-30T11:00:00.000Z';
const NEWER = '2026-11-30T12:00:00.000Z';

function Panel(): React.ReactElement {
  const { panel, close } = useSidePanel();
  return <button onClick={close}>{`panel ${panel?.kind ?? 'closed'}`}</button>;
}

/** Says when the chat read the button shares has arrived; it reads nothing while there is no backlog. */
function Loaded(): React.ReactElement | null {
  const name = usePlannerTarget();
  return name === null ? null : <LoadedChat name={name} />;
}

function LoadedChat({ name }: { name: string }): React.ReactElement | null {
  const { chat } = useBacklog(name);
  return chat ? <p>chat loaded</p> : null;
}

function show(phone = false): void {
  render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <PlannerButton phone={phone} />
          <Panel />
          <Loaded />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(usePathname).mockReturnValue('/');
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(listBacklogs).mockResolvedValue([backlogView()]);
  vi.mocked(getBacklog).mockResolvedValue(backlogView());
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView({ messages: [chatMessage({ createdAt: OLD })] }));
});

describe('PlannerButton', () => {
  mediaWidth(1280);

  it('lights the dot for a message never seen, and clears it when the panel is opened', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Planner, new message' }));

    expect(screen.getByText('panel planner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();
  });

  it('lights it again for a message that arrives after the panel was closed, and not while it is open', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Planner, new message' }));
    act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: 2, createdAt: NEW }) }));
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();

    await user.click(screen.getByText('panel planner'));
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();
    act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: 3, createdAt: NEWER }) }));

    expect(await screen.findByRole('button', { name: 'Planner, new message' })).toBeInTheDocument();
  });

  it('shows no dot for a message older than the last open, and lights it for a newer one', async () => {
    window.localStorage.setItem('swarmloop.planner.opened', JSON.stringify({ swarmloop: NEW }));
    show();
    await screen.findByText('chat loaded');
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();

    act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: 2, createdAt: NEWER }) }));

    expect(await screen.findByRole('button', { name: 'Planner, new message' })).toBeInTheDocument();
  });

  it('shows no dot without a backlog', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([]);
    show();

    await waitFor(() => expect(listBacklogs).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();
    expect(getBacklogChat).not.toHaveBeenCalled();
  });
});

describe('PlannerButton on a phone', () => {
  mediaWidth(375);

  it('is an icon button of at least 40 px that opens the panel', async () => {
    const user = userEvent.setup();
    show(true);
    const button = await screen.findByRole('button', { name: 'Planner, new message' });
    expect(button).toHaveStyle({ width: '40px', height: '40px' });

    await user.click(button);
    expect(screen.getByText('panel planner')).toBeInTheDocument();
  });
});
