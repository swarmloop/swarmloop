import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklog, getBacklogFigures } from '../../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../../lib/endpoints/endpoints';
import { backlogView } from '../../../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider, SidePanelProvider } from '../../shell';
import { MilestonePanel } from './milestone-panel';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  getBacklogFigures: vi.fn(),
  getBacklog: vi.fn(),
  addBacklogMilestone: vi.fn(),
  createBacklog: vi.fn(),
}));
vi.mock('../../../lib/endpoints/endpoints', () => ({ getSession: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

function renderPanel(onPick?: () => void, onNew?: (backlog: string) => void) {
  render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <MilestonePanel onPick={onPick} onNew={onNew} />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  );
}

beforeEach(() => {
  window.history.pushState(null, '', '/backlogs/inshop-crm-legacy-rewrite');
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(getBacklog).mockResolvedValue(backlogView({ name: 'inshop-crm-legacy-rewrite', owner: 'ada' }));
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
});

describe('MilestonePanel', () => {
  it('reads a pause and a resume from one live change of the scope, with no reload', async () => {
    renderPanel();
    await screen.findAllByRole('link');
    const tz = new Date().getTimezoneOffset();
    const active = () => screen.getByRole('img', { name: /^(In progress|Paused)$/ });
    expect(active()).toHaveAttribute('aria-label', 'In progress');
    const send = (paused: boolean): void => {
      const [first] = backlogFiguresView().backlogs;
      act(() =>
        receive('figures', {
          tz,
          part: { changed: { backlogs: [{ ...first, scope: { ...first.scope, paused } }] }, removed: [] },
        }),
      );
    };

    send(true);
    await waitFor(() => expect(active()).toHaveAttribute('aria-label', 'Paused'));
    expect(screen.queryByRole('img', { name: 'Working' })).not.toBeInTheDocument();

    send(false);
    await waitFor(() => expect(active()).toHaveAttribute('aria-label', 'In progress'));
    expect(getBacklogFigures).toHaveBeenCalledTimes(1);
  });

  it('lists the milestones of the selected backlog only, newest first, with their count', async () => {
    renderPanel();

    const rows = await screen.findAllByRole('link');
    expect(await screen.findByRole('heading', { name: /^Milestones 3$/ })).toBeInTheDocument();
    expect(rows.map((row) => row.getAttribute('href')?.split('=')[1])).toEqual(['2', '1', '0']);
    expect(screen.queryByText(/billing/)).not.toBeInTheDocument();
  });

  it('marks the milestone the milestone word names', async () => {
    window.history.pushState(null, '', '/backlogs/inshop-crm-legacy-rewrite?milestone=1');
    renderPanel();

    const rows = await screen.findAllByRole('link');
    const selected = rows.filter((row) => row.getAttribute('aria-current') === 'page');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveAttribute('href', '/backlogs/inshop-crm-legacy-rewrite?milestone=1');
  });

  it('marks no milestone while the word items names Backlog items', async () => {
    window.history.pushState(null, '', '/backlogs/inshop-crm-legacy-rewrite?milestone=items');
    renderPanel();

    const rows = await screen.findAllByRole('link');
    expect(rows.filter((row) => row.getAttribute('aria-current') === 'page')).toHaveLength(0);
  });

  it('gives the owner a + New that asks for the new milestone dialog of the backlog, not the Planner', async () => {
    const onNew = vi.fn();
    renderPanel(undefined, onNew);
    await screen.findAllByRole('link');

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: '+ New' }));

    expect(onNew).toHaveBeenCalledExactlyOnceWith('inshop-crm-legacy-rewrite');
    expect(new URLSearchParams(window.location.search).has('planner')).toBe(false);
  });

  it('has no + New for another person', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'grace' });
    renderPanel(undefined, vi.fn());
    await screen.findAllByRole('link');
    await waitFor(() => expect(getSession).toHaveBeenCalled());
    await waitFor(() => expect(getBacklog).toHaveBeenCalled());

    expect(screen.queryByRole('button', { name: '+ New' })).not.toBeInTheDocument();
  });

  it('carries the drop place of the last place on an open milestone row only', async () => {
    renderPanel();

    const rows = (await screen.findAllByRole('link')).map((link) => link.closest('li'));
    const groups = rows.map((row) => row?.getAttribute('data-drag-group') ?? null);
    const statuses = backlogFiguresView().backlogs[0]?.scope.milestones.map(({ status }) => status) ?? [];
    expect(groups.filter((group) => group !== null)).toHaveLength(
      statuses.filter((status) => status !== 'accepted').length,
    );
    expect(rows.find((row) => row?.hasAttribute('data-drag-group'))).toHaveAttribute(
      'data-drag-index',
      String(Number.MAX_SAFE_INTEGER),
    );
  });

  it('tells the page a row was picked', async () => {
    const onPick = vi.fn();
    renderPanel(onPick);

    await userEvent.setup({ delay: null }).click((await screen.findAllByRole('link'))[0]);

    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('writes the milestone word on a pick and keeps the other words of the page, such as the open Planner', async () => {
    window.history.pushState(null, '', '/backlogs/inshop-crm-legacy-rewrite?planner=inshop-crm-legacy-rewrite');
    renderPanel();

    await userEvent.setup({ delay: null }).click((await screen.findAllByRole('link'))[1]);

    const words = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/backlogs/inshop-crm-legacy-rewrite');
    expect(words.get('milestone')).toBe('1');
    expect(words.get('planner')).toBe('inshop-crm-legacy-rewrite');
  });
});
