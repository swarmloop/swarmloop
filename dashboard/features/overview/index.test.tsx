import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import {
  BacklogSwitch,
  MilestoneHeading,
  MilestoneSwitch,
  MoneyTiles,
  SentBack,
  StateChips,
  TaskRing,
  TimeBlock,
  useScope,
  WorkingNow,
} from './index';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams('backlog=swarmloop'),
}));

const scopes = overviewScopes();

function Overview() {
  const { scope, milestone, setBacklog, setMilestone } = useScope(scopes);
  if (scope === null) return null;
  const block = milestone?.block ?? scope.all;
  return (
    <>
      <BacklogSwitch scopes={scopes} selected={scope} onSelect={setBacklog} />
      <MilestoneSwitch scope={scope} selected={milestone} onSelect={setMilestone} />
      <MilestoneHeading scope={scope} milestone={milestone} />
      <StateChips scope={scope} />
      <TaskRing tasks={block.tasks} />
      <TimeBlock time={block.time} />
      <MoneyTiles money={block.money} />
      <SentBack sentBack={block.sentBack} />
      <WorkingNow runs={scope.working.runs} />
    </>
  );
}

describe('the Overview parts together', () => {
  it('show the backlog and milestone the URL selects, from one scope', () => {
    render(<Overview />);
    expect(screen.getByRole('heading', { level: 1, name: 'One look' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'swarmloop 85%' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('17 of 20 merged')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sent back before main' })).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();
  });
});
