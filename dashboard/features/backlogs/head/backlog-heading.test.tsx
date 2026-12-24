import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { backlogView } from '../../../test/fixtures/backlog-fixtures';
import { BacklogHeading } from './backlog-heading';

vi.mock('./repository-chip', () => ({
  RepositoryChip: ({ repository }: { repository: string }) => <i>{repository}</i>,
}));
vi.mock('../add-repository-dialog', () => ({
  AddRepositoryDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">Add a repository</div> : null),
}));

const view = backlogView({ repositories: ['api', 'web'] });

const heading = (owner: boolean) => <BacklogHeading view={view} owner={owner} onItems={vi.fn()} />;

describe('BacklogHeading', () => {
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
