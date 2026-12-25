import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogDecisions } from '../../lib/endpoints/backlog-endpoints';
import { backlogChatView, backlogView, task } from '../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { BacklogTabs } from './backlog-tabs';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklogDecisions: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

vi.mock('./chat/backlog-chat', () => ({
  BacklogChat: () => <p>planner decided: Use cards only</p>,
}));
vi.mock('./tasks/task-sections', () => ({ TaskSections: () => <p>the three sections</p> }));
vi.mock('./panel/backlog-sections', () => ({ BacklogSections: () => <p>Requirements</p> }));
vi.mock('./panel/milestone-order', () => ({ MilestoneOrder: () => <p>Milestones' order</p> }));

const view = backlogView({ tasks: [task({})] });

function tabs(count = 7) {
  return render(
    <BacklogTabs
      view={view}
      chat={backlogChatView()}
      login="ada"
      owner
      milestone={1}
      count={count}
      onItems={vi.fn()}
      onChat={vi.fn()}
    />,
    {
      wrapper: ({ children }) => (
        <QueryWrapper>
          <LiveBridgeProvider>{children}</LiveBridgeProvider>
        </QueryWrapper>
      ),
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getBacklogDecisions).mockResolvedValue([]);
  window.history.pushState(null, '', '/backlogs/swarmloop');
});

describe('BacklogTabs', () => {
  it('writes the selected tab in the text colour at a medium weight and the other in the quiet colour at a regular one', () => {
    tabs();

    const selected = getComputedStyle(screen.getByRole('tab', { name: /^Tasks/ }));
    const other = getComputedStyle(screen.getByRole('tab', { name: 'Planner chat' }));
    expect(selected.fontWeight).toBe('500');
    expect(other.fontWeight).toBe('400');
    expect(selected.color).not.toBe(other.color);
  });

  it('shows the server count on the Tasks tab and the three sections with the folded ones below', () => {
    tabs(7);

    expect(screen.getByRole('tab', { name: 'Tasks 7', selected: true })).toBeInTheDocument();
    expect(screen.getByText('the three sections')).toBeInTheDocument();
    expect(screen.getByText('Requirements')).toBeInTheDocument();
    expect(screen.getByText("Milestones' order")).toBeInTheDocument();
    expect(screen.queryByText(/planner decided/)).not.toBeInTheDocument();
  });

  it('writes the chat path as a new history entry when Planner chat is picked', async () => {
    tabs();
    const entries = window.history.length;

    await userEvent.click(screen.getByRole('tab', { name: 'Planner chat' }));

    expect(window.location.pathname).toBe('/backlogs/swarmloop/chat');
    expect(window.history.length).toBe(entries + 1);
  });

  it('shows the chat, with its decision lines, when the path names it, and goes back to the backlog path', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop/chat');
    tabs();

    expect(screen.getByRole('tab', { name: 'Planner chat', selected: true })).toBeInTheDocument();
    expect(screen.getByText('planner decided: Use cards only')).toBeInTheDocument();
    expect(screen.queryByText('the three sections')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /^Tasks/ }));

    expect(window.location.pathname).toBe('/backlogs/swarmloop');
  });

  it('asks for the decisions of the backlog only when the Planner chat tab is open', async () => {
    tabs();

    expect(getBacklogDecisions).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('tab', { name: 'Planner chat' }));

    expect(await screen.findByText('planner decided: Use cards only')).toBeInTheDocument();
    expect(getBacklogDecisions).toHaveBeenCalledWith('swarmloop');
  });
});
