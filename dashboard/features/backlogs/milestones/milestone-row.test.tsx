import { render, screen } from '@testing-library/react';
import type { BacklogFigures } from '@contract/backlog/figures';
import { describe, expect, it } from 'vitest';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { MilestoneRow } from './milestone-row';

const [working] = backlogFiguresView().backlogs as [BacklogFigures];
const active = working.scope.milestones.find(
  (pick) => pick.status === 'active',
) as BacklogFigures['scope']['milestones'][number];
const queued = working.scope.milestones.find((pick) => pick.status === 'queued') ?? {
  ...active,
  number: 4,
  status: 'queued' as const,
};
const proposed = working.proposed[0];

function row(pick = active, selected = false) {
  return render(<MilestoneRow pick={pick} backlog="inshop crm" selected={selected} onPick={() => undefined} />);
}

describe('MilestoneRow', () => {
  it('names the milestone and shows merged of total at the right, in mono', () => {
    row();

    expect(screen.getByText(`M${active.number} · ${active.title}`)).toBeInTheDocument();
    const figure = screen.getByText(`${active.block.tasks.merged}/${active.block.tasks.total}`);
    expect(figure).toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });

  it('draws the working icon, the money in the money colour with the time left, and the bar for the active milestone', () => {
    const left = structuredClone(active);
    left.block.time.leftMs = 7_200_000;
    left.block.money.total.usd = 12.5;
    row(left);

    expect(screen.getByRole('img', { name: 'Working' })).toBeInTheDocument();
    expect(screen.getByText('$12.50')).toHaveStyle({ fontFamily: 'var(--font-mono)', color: 'rgb(156, 39, 176)' });
    expect(screen.getByText('$12.50').parentElement).toHaveTextContent('$12.50 · about 2 h 0 min left');
    expect(screen.getByRole('img', { name: new RegExp(`^Milestone ${active.number}: merged`) })).toBeInTheDocument();
  });

  it('says the running count when no time left is known', () => {
    const noTime = structuredClone(active);
    noTime.block.time.leftMs = null;
    noTime.block.tasks.running = 3;
    row(noTime);

    expect(screen.getByText(/· 3 running$/)).toBeInTheDocument();
  });

  it('draws each segment of the bar with the server count', () => {
    const counted = structuredClone(active);
    Object.assign(counted.block.tasks, { merged: 4, running: 2, waiting: 3 });
    row(counted);

    expect(
      screen.getByRole('img', { name: `Milestone ${active.number}: merged 4, running 2, waiting 3` }),
    ).toBeInTheDocument();
  });

  it('says not started and draws no bar or merged-of-total figure for a queued or a proposed milestone', () => {
    const { unmount } = row(queued);
    expect(screen.queryByText(`${queued.block.tasks.merged}/${queued.block.tasks.total}`)).not.toBeInTheDocument();
    expect(screen.getByText('not started')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Not started' })).toBeInTheDocument();
    expect(screen.queryByTestId('segments-track')).not.toBeInTheDocument();
    unmount();

    row(proposed);
    expect(screen.getByText('not started')).toBeInTheDocument();
    expect(screen.queryByTestId('segments-track')).not.toBeInTheDocument();
  });

  it('links to the backlog on its milestone word and marks the selected row', () => {
    const { unmount } = row(active, true);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', `/backlogs/inshop%20crm?milestone=${active.number}`);
    expect(link).toHaveAttribute('aria-current', 'page');
    unmount();

    row(active, false);
    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
  });
});
