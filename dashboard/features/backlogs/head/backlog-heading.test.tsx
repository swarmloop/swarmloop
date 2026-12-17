import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { backlogView } from '../../../test/fixtures/backlog-fixtures';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { BacklogHeading } from './backlog-heading';

vi.mock('./repository-chip', () => ({
  RepositoryChip: ({ repository }: { repository: string }) => <i>{repository}</i>,
}));
vi.mock('../add-repository-dialog', () => ({
  AddRepositoryDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">Add a repository</div> : null),
}));

const scope = overviewScopes()[0];
const pick = scope.milestones[1];
const view = backlogView({ repositories: ['api', 'web'] });

const heading = (owner: boolean) => (
  <BacklogHeading pick={pick} scope={scope} view={view} owner={owner} onView={vi.fn()} />
);

describe('BacklogHeading', () => {
  it('shows the title and goal word for word, the goal clamped to two lines', () => {
    render(heading(false));
    expect(screen.getByRole('heading', { level: 1, name: 'Sales pipeline' })).toBeTruthy();
    expect(screen.getByText('Move the deals to the new CRM.')).toHaveStyle({ '-webkit-line-clamp': '2' });
  });

  it('shows the state words, the running count and the main words, in that order', () => {
    render(heading(false));
    const chips = screen.getByRole('region', { name: 'Milestone heading' }).querySelectorAll('.MuiChip-label');
    expect([...chips].map((chip) => chip.textContent)).toEqual([
      'All moving · nothing waits for you',
      '4 running',
      'main green',
    ]);
  });

  it('shows the backlog name, no goal and the summed running count for All milestones', () => {
    render(<BacklogHeading pick={null} scope={scope} view={view} owner={false} onView={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1, name: view.name })).toBeTruthy();
    expect(screen.queryByText('Move the deals to the new CRM.')).toBeNull();
    expect(screen.getByText(`${scope.all.tasks.running} running`)).toBeTruthy();
  });

  it('shows a chip per repository', () => {
    render(heading(false));
    expect(screen.getByText('Repositories')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('web')).toBeTruthy();
  });

  it('opens the add dialog from + Repository for the owner only', async () => {
    const { unmount } = render(heading(false));
    expect(screen.queryByRole('button', { name: 'Add a repository' })).toBeNull();
    unmount();
    render(heading(true));
    await userEvent.click(screen.getByRole('button', { name: 'Add a repository' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
