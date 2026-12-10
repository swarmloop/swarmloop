import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../../features/shell';
import { listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { getDoneLately, getFlow, getOverview, getReadiness, getStats, listRuns } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';
import { runSummary, statsView } from '../../test/fixtures/fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { listRunsFrom, runsPage } from '../../test/fixtures/runs-page';
import { overviewView } from '../../test/fixtures/overview-fixtures';
import StatsPage from './page';

vi.mock('../../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  getStats: vi.fn(),
  getOverview: vi.fn(),
  getDoneLately: vi.fn(),
  getFlow: vi.fn(),
  listRuns: vi.fn(),
}));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  vi.mocked(getStats).mockReset();
  vi.mocked(getStats).mockResolvedValue(statsView());
  vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
  vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
  vi.mocked(getDoneLately).mockResolvedValue([]);
  vi.mocked(getFlow).mockReset();
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(listBacklogs).mockResolvedValue([]);
  window.localStorage.clear();
  window.history.pushState(null, '', '/stats');
});

function renderPage(): void {
  render(
    <Shell onNewRun={vi.fn()}>
      <StatsPage />
    </Shell>,
    { wrapper: QueryWrapper },
  );
}

describe('StatsPage', () => {
  it("shows today's statistics with their range control and charts", async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Stats' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Runs: 4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All time' })).toBeInTheDocument();
    expect(screen.getByText('Server stalls per day')).toBeInTheDocument();
  });

  it('shows At a glance above the statistics, with its readiness line and its own period word', async () => {
    const user = userEvent.setup();
    renderPage();
    const glance = screen.getByRole('heading', { level: 2, name: 'At a glance' });
    expect(await screen.findByText('Everything is ready')).toBeInTheDocument();
    expect(
      glance.compareDocumentPosition(await screen.findByLabelText('Runs: 4')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(within(glance.parentElement as HTMLElement).getByRole('button', { name: '30 days' }));
    expect(window.location.search).toBe('?period=30d');
  });

  it('shows the statistics under the checks', async () => {
    renderPage();
    expect(await screen.findByLabelText('Runs: 4')).toBeInTheDocument();
    expect(screen.getByText('Why work came back')).toBeInTheDocument();
  });

  it('anchors the returns chart as returns', async () => {
    renderPage();
    await screen.findByLabelText('Runs: 4');
    const anchor = document.getElementById('returns');
    expect(anchor).not.toBeNull();
    expect(within(anchor as HTMLElement).getByText('Why work came back')).toBeInTheDocument();
    expect(within(anchor as HTMLElement).queryByText('Server stalls per day')).not.toBeInTheDocument();
  });

  it('reloads the statistics when the live runs change', async () => {
    renderPage();
    await screen.findByLabelText('Runs: 4');
    act(() => receive('runs', runsPage([runSummary()], { part: 'active' })));
    await waitFor(() => expect(vi.mocked(getStats)).toHaveBeenCalledTimes(2));
    act(() => receive('runs', runsPage([{ ...runSummary(), status: 'done' }], { part: 'done' })));
    await waitFor(() => expect(vi.mocked(getStats)).toHaveBeenCalledTimes(3));
  });
});
