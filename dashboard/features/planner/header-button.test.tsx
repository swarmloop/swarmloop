import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklog, getBacklogChat, listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';
import { backlogView, chatMessage, summaryOf } from '../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { mediaWidth } from '../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelHost, SidePanelProvider, useSidePanel } from '../shell';
import { PlannerPanel } from './chat-panel';
import { PlannerButton } from './header-button';
import { usePlannerTarget } from './use-planner-dot';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({ getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const OLD = '2026-11-30T10:00:00.000Z';
const NEW = '2026-11-30T11:00:00.000Z';
const NEWER = '2026-11-30T12:00:00.000Z';

function Panel(): React.ReactElement {
  const { panel, close } = useSidePanel();
  return <button onClick={close}>{`panel ${panel?.kind ?? 'closed'}`}</button>;
}

function Target(): React.ReactElement {
  return <span>{`target ${usePlannerTarget() ?? 'none'}`}</span>;
}

function show(phone = false): void {
  render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <PlannerButton phone={phone} />
          <Panel />
          <Target />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(listBacklogs).mockResolvedValue([{ ...summaryOf(backlogView()), lastMessageAt: OLD }]);
  // The dot reads the list and the event only: the api refuses the backlog page and its chat.
  vi.mocked(getBacklog).mockRejectedValue(new Error('GET /backlogs/:name is refused'));
  vi.mocked(getBacklogChat).mockRejectedValue(new Error('GET /backlogs/:name/messages is refused'));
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
    await waitFor(() => expect(listBacklogs).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Planner' });
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();

    act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: 2, createdAt: NEWER }) }));

    expect(await screen.findByRole('button', { name: 'Planner, new message' })).toBeInTheDocument();
  });

  it('keeps the dot off while the backlog list answers, when the last open is newer than its newest message', async () => {
    window.localStorage.setItem('swarmloop.planner.opened', JSON.stringify({ swarmloop: NEW }));
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label'],
      attributeOldValue: true,
    });
    show();
    await screen.findByText('target swarmloop');
    act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: 2, createdAt: NEWER }) }));
    const button = await screen.findByRole('button', { name: 'Planner, new message' });
    records.push(...observer.takeRecords());
    observer.disconnect();

    const labels = [...records.map((record) => record.oldValue), button.getAttribute('aria-label')];
    expect(labels).toEqual(['Planner', 'Planner, new message']);
  });

  it('reads no backlog page and no chat, however often the backlog changes', async () => {
    show();
    await screen.findByRole('button', { name: 'Planner, new message' });

    for (let index = 0; index < 10; index += 1) {
      const createdAt = new Date(Date.parse(NEW) + index * 60_000).toISOString();
      act(() => receive('backlog', { backlog: 'swarmloop', message: chatMessage({ id: index + 2, createdAt }) }));
    }

    expect(getBacklog).not.toHaveBeenCalled();
    expect(getBacklogChat).not.toHaveBeenCalled();
  });

  it('plans with a listed backlog when the open panel names one the list does not hold', async () => {
    window.history.replaceState(null, '', '/runs?planner=gone');
    show();
    expect(await screen.findByText('target swarmloop')).toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });

  it('moves an open panel that names a backlog the list does not hold to the listed one, in its address', async () => {
    window.history.replaceState(null, '', '/runs?planner=gone&about=a');
    render(
      <QueryWrapper>
        <LiveBridgeProvider>
          <SidePanelProvider>
            <SidePanelHost />
            <PlannerPanel />
          </SidePanelProvider>
        </LiveBridgeProvider>
      </QueryWrapper>,
    );
    await vi.waitFor(() => expect(window.location.search).toBe('?planner=swarmloop'));
    expect(screen.queryByText('gone')).toBeNull();
    window.history.replaceState(null, '', '/');
  });

  it('shows no dot without a backlog', async () => {
    vi.mocked(listBacklogs).mockResolvedValue([]);
    show();

    await waitFor(() => expect(listBacklogs).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Planner' })).toBeInTheDocument();
    expect(getBacklog).not.toHaveBeenCalled();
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
