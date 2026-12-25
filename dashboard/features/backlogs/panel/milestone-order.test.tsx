import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { moveBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, boardBacklog, itemsPart, milestone } from '../../../test/fixtures/backlog-fixtures';
import { MilestoneOrder } from './milestone-order';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  moveBacklogMilestone: vi.fn(),
  changeBacklogTask: vi.fn(),
}));

const onItems = vi.fn();
const answer = itemsPart({ lastDecisionId: 5 });

async function open(view = boardBacklog()): Promise<void> {
  render(<MilestoneOrder view={view} onItems={onItems} />);
  await userEvent.click(screen.getByRole('button', { name: /^Milestones' order/ }));
}

function twoQueued() {
  const view = boardBacklog();
  view.milestones.push(milestone({ number: 5, title: 'Later', status: 'queued', queuedAfter: 2 }));
  return view;
}

beforeEach(() => {
  onItems.mockReset();
  vi.mocked(moveBacklogMilestone).mockReset().mockResolvedValue(answer);
});

describe('MilestoneOrder', () => {
  it('is folded, and lists the queued and the proposed milestones once opened', async () => {
    render(<MilestoneOrder view={boardBacklog()} onItems={onItems} />);
    expect(screen.getByRole('button', { name: /^Milestones' order/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('M2 · Queue')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Milestones' order/ }));

    expect(screen.getByText('M2 · Queue')).toBeInTheDocument();
    expect(screen.getByText('M3 · Ideas')).toBeInTheDocument();
  });

  it('gives an active or an accepted milestone no handle', async () => {
    await open();

    expect(screen.queryByRole('button', { name: 'Move M1 · Board' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move M4/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move M2 · Queue' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move M3 · Ideas' })).toBeInTheDocument();
  });

  it('moves a queued milestone up by keyboard with the number it follows', async () => {
    await open(twoQueued());

    screen.getByRole('button', { name: 'Move M5 · Later' }).focus();
    await userEvent.keyboard(' {ArrowUp} ');

    expect(moveBacklogMilestone).toHaveBeenCalledWith('swarmloop', 5, null);
    await waitFor(() => expect(onItems).toHaveBeenCalledWith(answer));
  });

  it('puts a milestone after the one it is dropped below, by a pointer drop', async () => {
    await open(twoQueued());
    const below = screen.getByText('M5 · Later').closest('[data-drag-group]') as HTMLElement;
    document.elementFromPoint = vi.fn(() => below);

    const handle = screen.getByRole('button', { name: 'Move M2 · Queue' });
    fireEvent.pointerDown(handle, { pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });

    expect(moveBacklogMilestone).toHaveBeenCalledWith('swarmloop', 2, 5);
  });

  it('says the server refusal under the list', async () => {
    vi.mocked(moveBacklogMilestone).mockRejectedValueOnce(new Error('Not allowed'));
    await open(twoQueued());

    screen.getByRole('button', { name: 'Move M5 · Later' }).focus();
    await userEvent.keyboard(' {ArrowUp} ');

    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed');
  });

  it('shows nothing when no milestone is queued or proposed', () => {
    const { container } = render(<MilestoneOrder view={backlogView({ milestones: [] })} onItems={onItems} />);

    expect(container).toBeEmptyDOMElement();
  });
});
