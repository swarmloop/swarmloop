import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { Links, MoneyTiles, ScopeCounts, SeeAllLink, SentBack, TimeBlock, useScope, WorkingNow } from './index';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams('backlog=swarmloop'),
}));

vi.mock('../shell/use-selected-backlog', () => ({
  useSelectedBacklog: () => ({ name: 'swarmloop', backlogs: [], select: vi.fn() }),
}));

const scopes = overviewScopes();

function Overview() {
  const { scope, milestone } = useScope(scopes);
  if (scope === null) return null;
  const block = milestone?.block ?? scope.all;
  return (
    <>
      <h1>{milestone?.title ?? scope.backlog}</h1>
      <ScopeCounts tasks={block.tasks} />
      <TimeBlock time={block.time} />
      <MoneyTiles money={block.money} />
      <SentBack sentBack={block.sentBack} />
      <WorkingNow runs={scope.working.runs} backlog={scope.backlog} />
    </>
  );
}

describe('the Overview parts together', () => {
  it('show the backlog and milestone the URL selects, from one scope', () => {
    render(<Overview />);
    expect(screen.getByRole('heading', { level: 1, name: 'One look' })).toBeInTheDocument();
    expect(screen.getByText(/of them epics with/)).toHaveTextContent('20 tasks, 3 of them epics with 14 subtasks');
    expect(screen.getByRole('heading', { name: 'Sent back before main' })).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();
  });
});

describe('the Overview links', () => {
  it('point to the backlog, the planner chat and all statistics, and see all to the active runs', () => {
    render(
      <>
        <Links backlog="swarmloop" />
        <SeeAllLink backlog="swarmloop" />
      </>,
    );
    expect(screen.getByRole('link', { name: 'Backlog' })).toHaveAttribute('href', '/backlogs/swarmloop');
    expect(screen.getByRole('link', { name: 'Planner chat' })).toHaveAttribute('href', '/?backlog=swarmloop&planner=');
    expect(screen.getByRole('link', { name: 'All statistics' })).toHaveAttribute('href', '/stats');
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute(
      'href',
      '/runs?show=active&backlog=swarmloop',
    );
  });

  it('send All backlogs to the backlog list and the planner without a name', () => {
    render(<Links backlog={null} />);
    expect(screen.getByRole('link', { name: 'Backlog' })).toHaveAttribute('href', '/backlogs');
    expect(screen.getByRole('link', { name: 'Planner chat' })).toHaveAttribute('href', '/?backlog=swarmloop&planner=');
  });
});
