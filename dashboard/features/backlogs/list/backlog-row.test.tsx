import { render, screen } from '@testing-library/react';
import type { BacklogFigures } from '@contract/backlog/figures';
import { describe, expect, it } from 'vitest';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { BacklogRow } from './backlog-row';

const [working, notStarted, done] = backlogFiguresView().backlogs as [BacklogFigures, BacklogFigures, BacklogFigures];

describe('BacklogRow', () => {
  it('draws the running dot, merged/total and the bar of a working backlog with a red blocked segment', () => {
    render(<BacklogRow figures={working} selected={false} />);

    expect(screen.getByTitle('Running')).toBeInTheDocument();
    const { container } = render(
      <RunStateIcon view={{ word: 'Working', tip: '', tone: 'working', icon: 'working' }} />,
    );
    expect(getComputedStyle(screen.getByTitle('Running')).color).toBe(
      getComputedStyle(container.querySelector('svg') as SVGElement).color,
    );
    expect(screen.getByText(/^\d+\/\d+$/)).toBeInTheDocument();
    expect(screen.getByText('1 blocked')).toBeInTheDocument();
    const keys = screen.getAllByTestId('segment').map((segment) => segment.getAttribute('data-key'));
    expect(keys).toContain('blocked');
    expect(screen.getByRole('img', { name: /blocked 1/ })).toBeInTheDocument();
  });

  it('puts the money, the running count and the red blocked words on one line', () => {
    const noTime = structuredClone(working);
    const block = noTime.scope.milestones.find((pick) => pick.number === noTime.shown)?.block;
    if (block) {
      block.time.leftMs = null;
      block.tasks.running = 3;
    }
    render(<BacklogRow figures={noTime} selected={false} />);

    expect(screen.getByText(/· 3 running/)).toHaveTextContent(/^\$\d+ · 3 running · 1 blocked$/);
  });

  it('draws each segment of the bar with the server count, waiting kept whole while a task is blocked', () => {
    const active = { ...(working.active as NonNullable<BacklogFigures['active']>) };
    Object.assign(active, { merged: 4, running: 2, waiting: 2, blocked: 1 });
    render(<BacklogRow figures={{ ...working, active }} selected={false} />);

    expect(
      screen.getByRole('img', { name: `Milestone ${active.number}: merged 4, running 2, blocked 1, waiting 2` }),
    ).toBeInTheDocument();
  });

  it('draws a hollow circle and no merged/total for a backlog not started', () => {
    const afterDone = structuredClone(notStarted);
    Object.assign(afterDone.scope.milestones[0] as object, { number: 1, status: 'accepted' });
    render(<BacklogRow figures={afterDone} selected={false} />);

    expect(screen.getByTitle('Not started')).toBeInTheDocument();
    expect(screen.queryByText(/^\d+\/\d+$/)).not.toBeInTheDocument();
    expect(screen.getByText(/^M2 not started · /)).toBeInTheDocument();
    expect(screen.getByText(/^M1 done · last change /)).toBeInTheDocument();
  });

  it('draws the check, merged/total and the done line of a done backlog', () => {
    render(<BacklogRow figures={done} selected={false} />);

    expect(screen.getByTitle('Done')).toBeInTheDocument();
    expect(screen.getByText(/^\d+\/\d+$/)).toBeInTheDocument();
    expect(screen.getByText(/^M1 done/)).toBeInTheDocument();
    const money = screen.getByText(/^\$\d+$/);
    expect(money).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByText(/^M1 done/)).not.toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });

  it('links to its backlog and marks the open one', () => {
    const { rerender } = render(<BacklogRow figures={working} selected />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/backlogs/inshop-crm-legacy-rewrite');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).toHaveClass('Mui-selected');

    rerender(<BacklogRow figures={working} selected={false} />);
    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
  });
});
