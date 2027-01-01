import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { MoneyTiles, ScopeCounts, SeeAllLink, SentBack, TimeBlock, useScope, WorkingNow } from './index';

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
      <TimeBlock time={block.time} paused={false} />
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
  it('sends see all to the active runs of the backlog', () => {
    render(<SeeAllLink backlog="swarmloop" />);
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute(
      'href',
      '/runs?show=active&backlog=swarmloop',
    );
  });
});
