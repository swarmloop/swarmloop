import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { deleteBacklog, getBacklogFigures, setRepositoryAccess } from '../../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView, itemsPart, milestone } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider, SidePanelProvider, useBacklogFigures } from '../../shell';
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
  deleteBacklog: vi.fn(),
  getBacklogFigures: vi.fn(),
  setRepositoryAccess: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const view = backlogView({
  repositories: ['api', 'web'],
  milestones: [milestone({ number: 1 }), milestone({ number: 2 })],
  taskCount: 14,
});

/** The scope of the backlog of the view, with `working` runs at work and `usd` in its all-time totals. */
function scopeOf(working: number, usd: number): OverviewScope {
  const entry = backlogFiguresView().backlogs.find((item) => item.backlog === view.name);
  if (!entry) throw new Error('fixture');
  const { scope } = entry;
  return {
    ...scope,
    working: { runs: [], count: working },
    all: { ...scope.all, money: { ...scope.all.money, total: { ...scope.all.money.total, usd } } },
  };
}

const heading = (owner: boolean, scope = scopeOf(2, 12.5)) => (
  <BacklogHeading view={view} owner={owner} onItems={vi.fn()} chat={backlogChatView({ older: 4 })} scope={scope} />
);

const headingOf = (current: BacklogView, owner: boolean, onItems = vi.fn()) => (
  <BacklogHeading
    view={current}
    owner={owner}
    onItems={onItems}
    chat={backlogChatView({ older: 4 })}
    scope={scopeOf(2, 12.5)}
  />
);

/** The page holds the list of the backlogs through its figures, so a delete refetches the list the default is read from. */
function ListHeld({ children }: { children: ReactNode }) {
  useBacklogFigures();
  return <>{children}</>;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <ListHeld>{children}</ListHeld>
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

/** Opens the owner's Delete backlog and confirms it, the list read after the delete being `left`. */
async function deleteWithListLeft(left: BacklogFiguresView): Promise<void> {
  let deleted = false;
  vi.mocked(deleteBacklog).mockImplementation(async () => {
    deleted = true;
  });
  vi.mocked(getBacklogFigures).mockImplementation(async () => (deleted ? left : backlogFiguresView()));
  render(heading(true), { wrapper: Wrapper });
  await userEvent.click(await screen.findByRole('button', { name: 'Delete backlog' }));
  await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
}

beforeEach(() => {
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(deleteBacklog).mockResolvedValue(undefined);
  window.history.replaceState(null, '', '/backlogs/swarmloop');
});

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

  it('shows Delete backlog to the owner only', async () => {
    const { unmount } = render(heading(false), { wrapper: Wrapper });
    expect(screen.queryByRole('button', { name: 'Delete backlog' })).toBeNull();
    unmount();
    render(heading(true), { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: 'Delete backlog' })).toBeTruthy();
  });

  it('asks with the milestones, tasks, chat and cost that go, and the runs at work now', async () => {
    render(heading(true), { wrapper: Wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
    expect(screen.getByText('Delete backlog swarmloop?')).toBeTruthy();
    expect(
      screen.getByText(
        "Deleting swarmloop also deletes 2 milestones, 14 tasks with their runs, the planner chat with 5 messages and the $12.50 all-time cost in the totals. 2 runs are at work now and will be stopped. Only swarmloop's own data on this machine is deleted; the repositories, branches and merge requests on the code host stay as they are. This cannot be undone.",
      ),
    ).toBeTruthy();
  });

  it('leaves out the runs-at-work sentence when no run is at work', async () => {
    render(heading(true, scopeOf(0, 0)), { wrapper: Wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
    expect(
      screen.getByText(
        "Deleting swarmloop also deletes 2 milestones, 14 tasks with their runs, the planner chat with 5 messages and the $0 all-time cost in the totals. Only swarmloop's own data on this machine is deleted; the repositories, branches and merge requests on the code host stay as they are. This cannot be undone.",
      ),
    ).toBeTruthy();
  });

  it('sends nothing when the person cancels', async () => {
    render(heading(true), { wrapper: Wrapper });
    await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteBacklog).not.toHaveBeenCalled();
  });

  it('opens the default backlog of the ones left after the confirm', async () => {
    const list = backlogFiguresView();
    await deleteWithListLeft({ ...list, backlogs: list.backlogs.filter((entry) => entry.backlog !== view.name) });
    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs/inshop-crm-legacy-rewrite'));
  });

  it('opens the backlog list after the confirm when none is left', async () => {
    await deleteWithListLeft({ ...backlogFiguresView(), backlogs: [] });
    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs'));
  });
});
