import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { OverviewScope } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { MilestoneHeading } from './milestone-heading';
import { StateChips } from './state-chips';
import { TaskRing } from './task-ring';

const [inshop, , all] = overviewScopes();
const chips = () => screen.getAllByText(/./).map((e) => e.textContent);

describe('MilestoneHeading', () => {
  it('shows the title and goal word for word, and the sub-line', () => {
    render(<MilestoneHeading scope={inshop} milestone={inshop.milestones[1]} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Sales pipeline' })).toBeInTheDocument();
    expect(screen.getByText('Move the deals to the new CRM.')).toBeInTheDocument();
    expect(screen.getByText('4 repositories · 22 tasks, 3 of them epics with 14 subtasks')).toBeInTheDocument();
  });

  it('names the backlog for All milestones, with no goal', () => {
    render(<MilestoneHeading scope={inshop} milestone={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();
    expect(screen.queryByText('Move the deals to the new CRM.')).not.toBeInTheDocument();
  });

  it('says All backlogs for the sum', () => {
    render(<MilestoneHeading scope={all} milestone={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'All backlogs' })).toBeInTheDocument();
  });
});

describe('StateChips', () => {
  it('shows moving, last merge and main green', () => {
    render(<StateChips scope={inshop} />);
    expect(chips()).toEqual(['All moving · nothing waits for you', 'last merge 2h 33m ago', 'main green']);
  });

  it('shows what waits, no merge and red repositories', () => {
    const scope: OverviewScope = {
      ...inshop,
      state: { kind: 'waits', count: 3 },
      sinceMergeMs: null,
      main: { repositories: 4, red: ['api', 'web'], green: 2, unchecked: 0 },
    };
    render(<StateChips scope={scope} />);
    expect(chips()).toEqual(['3 waits for you', 'no merge yet', 'main red in api, web']);
  });

  it('shows Blocked with why and main not checked yet', () => {
    const scope: OverviewScope = {
      ...inshop,
      state: { kind: 'blocked', why: 'Docker is not reachable' },
      main: { repositories: 4, red: [], green: 0, unchecked: 4 },
    };
    render(<StateChips scope={scope} />);
    expect(chips()).toEqual(['Blocked · Docker is not reachable', 'last merge 2h 33m ago', 'main not checked yet']);
  });
});

describe('TaskRing', () => {
  it('shows the percent, merged of total and running in its middle, and the parts in words', () => {
    render(<TaskRing tasks={inshop.milestones[1].block.tasks} />);
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByText('10 of 22 merged')).toBeInTheDocument();
    expect(screen.getByText('4 running')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Tasks: merged 10, running 4, waiting 8' })).toBeInTheDocument();
    expect(screen.getAllByTestId('segment')).toHaveLength(3);
  });
});
