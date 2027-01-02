import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { NewMilestoneDialog } from './new-milestone-dialog';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ addBacklogMilestone: vi.fn() }));

const part = (...numbers: number[]) =>
  ({ milestones: { changed: numbers.map((number) => ({ number })), removed: [], order: [] } }) as never;

function open(onClose = vi.fn(), onMade = vi.fn()) {
  render(
    <QueryWrapper>
      <NewMilestoneDialog backlog="shop" onClose={onClose} onMade={onMade} />
    </QueryWrapper>,
  );
  return { onClose, onMade, user: userEvent.setup({ delay: null }) };
}

beforeEach(() => {
  window.history.pushState(null, '', '/backlogs/shop?tab=tasks');
  vi.mocked(addBacklogMilestone).mockReset();
});

describe('NewMilestoneDialog', () => {
  it('keeps Create off while the title is blank', async () => {
    const { user } = open();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();

    await user.type(screen.getByLabelText('Title'), '  ');
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });

  it('sends the title and an empty goal, then shows the new milestone by its number', async () => {
    vi.mocked(addBacklogMilestone).mockResolvedValue(part(3, 2));
    const { user, onClose, onMade } = open();

    await user.type(screen.getByLabelText('Title'), 'Checkout');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onMade).toHaveBeenCalledTimes(1));
    expect(addBacklogMilestone).toHaveBeenCalledWith('shop', { title: 'Checkout', goal: '' });
    expect(window.location.pathname).toBe('/backlogs/shop');
    expect(new URLSearchParams(window.location.search).get('milestone')).toBe('3');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says the server's refusal in the dialog and keeps the typed text", async () => {
    vi.mocked(addBacklogMilestone).mockRejectedValue(new Error('Only the owner may make a milestone.'));
    const { user, onClose } = open();

    await user.type(screen.getByLabelText('Title'), 'Checkout');
    await user.type(screen.getByLabelText('Goal'), 'Pay by card');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner may make a milestone.');
    expect(screen.getByLabelText('Title')).toHaveValue('Checkout');
    expect(screen.getByLabelText('Goal')).toHaveValue('Pay by card');
    expect(onClose).not.toHaveBeenCalled();
  });
});
