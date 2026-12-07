import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptMilestone, runMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, boardBacklog, task } from '../../../test/fixtures/backlog-fixtures';
import { ItemsHeader, MilestoneHeader, type MilestonePlace } from './milestone-header';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ runMilestone: vi.fn(), acceptMilestone: vi.fn() }));

const onView = vi.fn();
const onToggle = vi.fn();

function header(
  number: number,
  { view = boardBacklog(), owner = true, place = null as MilestonePlace | null, folded = false } = {},
): void {
  const shown = view.milestones.find((item) => item.number === number)!;
  render(
    <MilestoneHeader
      view={view}
      milestone={shown}
      owner={owner}
      folded={folded}
      onToggle={onToggle}
      onView={onView}
      place={place}
      onDrop={vi.fn()}
    />,
  );
}

const doneView = backlogView({
  requirements: [],
  tasks: [task({ slug: 'a', status: 'merged' }), task({ slug: 'b', status: 'skipped' })],
});

beforeEach(() => {
  onView.mockReset();
  onToggle.mockReset();
  vi.mocked(runMilestone).mockReset();
  vi.mocked(acceptMilestone).mockReset();
});

describe('MilestoneHeader figures', () => {
  it('shows the number, the title and the state in words', () => {
    header(1);

    expect(screen.getByRole('button', { name: 'M1 · Board' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it.each([
    [2, 'Queued'],
    [3, 'Proposed'],
    [4, 'Accepted'],
  ])('says the state of M%i as %s', (number, word) => {
    header(number);

    expect(screen.getByText(word)).toBeInTheDocument();
  });

  it('shows the progress of the tasks and the requirements met', () => {
    header(1);

    expect(screen.getByText('0/5 tasks')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'M1 · Board progress' })).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText('7/9 requirements met')).toBeInTheDocument();
  });

  it('shows the time left, and nothing when the server has none', () => {
    header(1);
    expect(screen.getByText('~1h 30m left')).toBeInTheDocument();
  });

  it('shows no time left for a milestone without one', () => {
    header(2);

    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
  });

  it('shows the cost as the server counted it, and its two parts in the tooltip', async () => {
    header(1);

    await userEvent.hover(screen.getByText('$1,240'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('$1,240: tasks $1,030, planner $210');
  });

  it('does not add the parts up', async () => {
    const view = boardBacklog();
    view.milestones[0].cost = { usd: 500, tasksUsd: 100, plannerUsd: 100 };
    header(1, { view });

    expect(screen.getByText('$500')).toBeInTheDocument();
    await userEvent.hover(screen.getByText('$500'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('$500: tasks $100, planner $100');
  });
});

describe('MilestoneHeader goal', () => {
  it('shows the goal wrapped', () => {
    header(1);

    const goal = screen.getByText('The backlog reads like a board');
    expect(getComputedStyle(goal.closest('div[class]')!.parentElement!).overflowWrap).toBe('anywhere');
    expect(screen.queryByText('Show the whole goal')).not.toBeInTheDocument();
  });

  it('folds a long goal behind Show the whole goal and does not cut it', () => {
    const view = boardBacklog();
    view.milestones[0].goal = Array.from({ length: 12 }, (_, index) => `Goal line ${index + 1}`).join('\n\n');
    header(1, { view });

    const summary = screen.getByText('Show the whole goal');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(within(summary.closest('details')!).getByText('Goal line 12')).toBeInTheDocument();
  });
});

describe('MilestoneHeader fold', () => {
  it('folds on a click on the title and on the header', async () => {
    header(1);

    await userEvent.click(screen.getByRole('button', { name: 'M1 · Board' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByText('Active'));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('says whether the group is open', () => {
    header(1, { folded: true });

    expect(screen.getByRole('button', { name: 'M1 · Board' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not fold on a click on the handle', async () => {
    document.elementFromPoint = vi.fn(() => document.body);
    header(2, { place: { group: 'milestones:queued', index: 0, count: 1 } });

    await userEvent.click(screen.getByRole('button', { name: 'Move M2 · Queue' }));

    expect(onToggle).not.toHaveBeenCalled();
  });

  it('has a handle only for a queued or a proposed milestone', () => {
    header(1);

    expect(screen.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
  });

  it('folds the backlog items by their count', async () => {
    render(<ItemsHeader count={3} folded={false} onToggle={onToggle} />);

    await userEvent.click(screen.getByRole('button', { name: 'Backlog items (3)' }));

    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe('MilestoneHeader action', () => {
  it('starts a proposed milestone for the owner', async () => {
    const answer = backlogView({ paused: true });
    vi.mocked(runMilestone).mockResolvedValue(answer);
    header(3);

    await userEvent.click(screen.getByRole('button', { name: 'Run M3' }));

    expect(runMilestone).toHaveBeenCalledWith('swarmloop', 3);
    expect(onView).toHaveBeenCalledWith(answer);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('shows a refusal of the start', async () => {
    vi.mocked(runMilestone).mockRejectedValue(new Error('Already running'));
    header(3);

    await userEvent.click(screen.getByRole('button', { name: 'Run M3' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Already running');
  });

  it('offers Run only on a proposed milestone', () => {
    header(2);

    expect(screen.queryByRole('button', { name: /^Run / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Accept / })).not.toBeInTheDocument();
  });

  it('shows no action to anyone else', () => {
    header(3, { owner: false });

    expect(screen.queryByRole('button', { name: 'Run M3' })).not.toBeInTheDocument();
  });

  it('shows Accept to the owner, disabled while the work is not done', () => {
    header(1);

    expect(screen.getByRole('button', { name: 'Accept M1' })).toBeDisabled();
  });

  it('accepts after the confirm when the work is done', async () => {
    const answer = backlogView({ paused: true });
    vi.mocked(acceptMilestone).mockResolvedValue(answer);
    header(3, { view: doneView });

    await userEvent.click(screen.getByRole('button', { name: 'Accept M3' }));
    expect(acceptMilestone).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Accept milestone' }));

    expect(acceptMilestone).toHaveBeenCalledWith('swarmloop', 3);
    expect(onView).toHaveBeenCalledWith(answer);
  });

  it('shows a refusal of the accept in the dialog', async () => {
    vi.mocked(acceptMilestone).mockRejectedValue(new Error('Work is not done'));
    header(3, { view: doneView });

    await userEvent.click(screen.getByRole('button', { name: 'Accept M3' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Accept milestone' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Work is not done');
  });

  it('shows no Accept to anyone else', () => {
    header(3, { view: doneView, owner: false });

    expect(screen.queryByRole('button', { name: 'Accept M3' })).not.toBeInTheDocument();
  });
});
