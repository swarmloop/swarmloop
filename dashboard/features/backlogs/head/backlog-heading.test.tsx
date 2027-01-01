import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { BacklogView } from '@contract/backlog/backlog';
import { setRepositoryAccess } from '../../../lib/endpoints/backlog-endpoints';
import { backlogView, itemsPart, milestone } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { BacklogHeading } from './backlog-heading';

vi.mock('./repository-chip', () => ({
  RepositoryChip: ({ repository, readOnly }: { repository: string; readOnly: boolean }) => (
    <i>{readOnly ? `${repository} · read only` : repository}</i>
  ),
}));
vi.mock('../add-repository-dialog', () => ({
  AddRepositoryDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">Add a repository</div> : null),
}));
vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  setRepositoryAccess: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const view = backlogView({
  repositories: ['api', 'web'],
  milestones: [milestone({ number: 1 }), milestone({ number: 2 })],
});

const heading = (owner: boolean) => <BacklogHeading view={view} owner={owner} onItems={vi.fn()} />;

const headingOf = (current: BacklogView, owner: boolean, onItems = vi.fn()) => (
  <BacklogHeading view={current} owner={owner} onItems={onItems} />
);

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryWrapper>{children}</QueryWrapper>;
}

describe('BacklogHeading', () => {
  it('shows a chip per repository', () => {
    render(heading(false), { wrapper: Wrapper });
    expect(screen.getByText('Repositories')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('web')).toBeTruthy();
  });

  it('opens the add dialog from + Repository for the owner only', async () => {
    const { unmount } = render(heading(false), { wrapper: Wrapper });
    expect(screen.queryByRole('button', { name: 'Add a repository' })).toBeNull();
    unmount();
    render(heading(true), { wrapper: Wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Add a repository' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows a read-only repository as such to the owner and to a non-owner', () => {
    const { unmount } = render(headingOf({ ...view, readOnly: ['web'] }, true), { wrapper: Wrapper });
    expect(screen.getByText('web · read only')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    unmount();
    render(headingOf({ ...view, readOnly: ['web'] }, false), { wrapper: Wrapper });
    expect(screen.getByText('web · read only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Access of web' })).toBeNull();
  });

  it('sets a repository read only from its Access menu and passes the answer on', async () => {
    const answer = itemsPart({
      own: { repositories: ['api', 'web'], readOnly: ['web'], mergeMode: 'green', paused: false },
    });
    vi.mocked(setRepositoryAccess).mockResolvedValue(answer);
    const onItems = vi.fn();
    render(headingOf(view, true, onItems), { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Access of web' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Read only' }));

    expect(setRepositoryAccess).toHaveBeenCalledWith(view.name, { repository: 'web', readOnly: true });
    await vi.waitFor(() => expect(onItems).toHaveBeenCalledWith(answer));
  });

  it('shows a refused change as an alert, cleared on the next choice', async () => {
    vi.mocked(setRepositoryAccess)
      .mockRejectedValueOnce(new Error('Only the owner can change the access'))
      .mockResolvedValueOnce(itemsPart());
    render(headingOf(view, true), { wrapper: Wrapper });

    await userEvent.click(screen.getByRole('button', { name: 'Access of web' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Read only' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner can change the access');

    await userEvent.click(screen.getByRole('button', { name: 'Access of web' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Read only' }));
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('has no Delete backlog, which stands in the milestone card', () => {
    render(heading(true), { wrapper: Wrapper });
    expect(screen.queryByRole('button', { name: 'Delete backlog' })).toBeNull();
  });
});
