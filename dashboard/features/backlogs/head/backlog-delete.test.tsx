import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewScope } from '@contract/api';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { deleteBacklog, getBacklogFigures } from '../../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView } from '../../../test/fixtures/backlog-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider, SidePanelProvider, useBacklogFigures } from '../../shell';
import { BacklogDelete } from './backlog-delete';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  deleteBacklog: vi.fn(),
  getBacklogFigures: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const view = backlogView({ name: 'swarmloop' });

function scopeOfView(): OverviewScope {
  const entry = backlogFiguresView().backlogs.find((item) => item.backlog === view.name);
  if (!entry) throw new Error('fixture');
  return entry.scope;
}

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
  render(<BacklogDelete view={view} chat={backlogChatView()} scope={scopeOfView()} />, { wrapper: Wrapper });
  await userEvent.click(await screen.findByRole('button', { name: 'Delete backlog' }));
  await userEvent.click(screen.getByRole('button', { name: 'Delete backlog' }));
}

beforeEach(() => {
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(deleteBacklog).mockResolvedValue(undefined);
  window.history.replaceState(null, '', '/backlogs/swarmloop');
});

describe('BacklogDelete', () => {
  it('moves an open planner of the deleted backlog to the default one, and keeps the panel open', async () => {
    window.history.replaceState(null, '', `/backlogs/${view.name}?planner=${view.name}`);
    const list = backlogFiguresView();
    await deleteWithListLeft({ ...list, backlogs: list.backlogs.filter((entry) => entry.backlog !== view.name) });
    await vi.waitFor(() => expect(window.location.pathname).toBe('/backlogs/inshop-crm-legacy-rewrite'));
    expect(window.location.search).toBe('?planner=');
  });
});
