import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogFigures, listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getReadiness, getSession, listProjects, listRemote, listRuns } from '../lib/endpoints/endpoints';
import { backlogView, summaryOf } from '../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { QueryWrapper } from '../test/render/query-wrapper';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { mediaWidth } from '../test/environment/viewport';
import { theme } from '../lib/appearance/theme';
import { DashboardShell } from './dashboard-shell';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  removeRun: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklogFigures: vi.fn(),
  createBacklog: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

function renderShell(): void {
  render(
    <ThemeProvider theme={theme}>
      <QueryWrapper>
        <DashboardShell>
          <p>page content</p>
        </DashboardShell>
      </QueryWrapper>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: '2026-01-01T00:00:00.000Z' });
  vi.mocked(getSession).mockResolvedValue({ user: null });
  window.history.pushState(null, '', '/backlogs/inshop-crm-legacy-rewrite');
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(listBacklogs).mockResolvedValue([summaryOf(backlogView())]);
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
});

fakeIntersectionObserver();

describe('Shell on the Backlogs tab at desktop width', () => {
  mediaWidth(1280);

  it('puts Backlogs next to Runs and shows the milestones of the backlog in the drawer, filled surface.panel', async () => {
    renderShell();

    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Overview', 'Runs', 'Backlogs', 'Statistics']);
    expect(within(nav).getByRole('link', { name: 'Backlogs' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Runs' })).not.toHaveAttribute('aria-current');
    expect((await screen.findAllByRole('link', { name: /^.*M\d · / })).length).toBeGreaterThan(0);
    const heading = await screen.findByRole('heading', { name: /^Milestones/ });
    expect(screen.queryByRole('link', { name: /^inshop-crm-legacy-rewrite/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the list of milestones' })).not.toBeInTheDocument();
    const paper = heading.closest('.MuiDrawer-paper') as HTMLElement;
    expect(getComputedStyle(paper).backgroundColor).toBe('var(--mui-palette-surface-panel)');
  });
});

describe('Shell on the Backlogs tab at 375 px', () => {
  mediaWidth(375);

  it('keeps the milestones in a temporary drawer opened by a button', async () => {
    renderShell();

    expect(screen.queryByRole('heading', { name: /^Milestones/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open the list of milestones' }));
    expect(await screen.findByRole('heading', { name: /^Milestones/ })).toBeInTheDocument();
  });

  it('closes the drawer on picking a milestone', async () => {
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: 'Open the list of milestones' }));
    await userEvent.click((await screen.findAllByRole('link', { name: /M\d · / }))[0]);

    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Milestones/ })).not.toBeInTheDocument());
  });
});

describe('Shell on /runs', () => {
  mediaWidth(1280);

  it('shows the runs panel and no milestones on a route that is not a backlog', async () => {
    window.history.pushState(null, '', '/runs');
    renderShell();

    expect(await screen.findByRole('heading', { name: /^Active runs/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Milestones/ })).not.toBeInTheDocument();
  });
});
