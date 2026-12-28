import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../../features/shell';
import { listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { getReadiness } from '../../lib/endpoints/endpoints';
import { emitted, receive } from '../../test/environment/fake-socket';
import { statsView } from '../../test/fixtures/fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import StatsPage from './page';

vi.mock('../../lib/endpoints/endpoints', () => ({ getReadiness: vi.fn() }));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
  vi.mocked(listBacklogs).mockResolvedValue([]);
  window.localStorage.clear();
  window.history.pushState(null, '', '/stats');
});

/** The page, and the whole report the server answers its watch with. */
function renderPage(): void {
  render(
    <Shell onNewRun={vi.fn()}>
      <StatsPage />
    </Shell>,
    { wrapper: QueryWrapper },
  );
  act(() => receive('stats', { days: 30, part: { view: statsView() } }));
}

describe('StatsPage', () => {
  it("shows today's statistics with their range control and charts", async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Stats' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Runs: 4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All time' })).toBeInTheDocument();
    expect(screen.getByText('Server stalls per day')).toBeInTheDocument();
  });

  it('shows the readiness line and the links to the other pages after the statistics', async () => {
    renderPage();
    const statistics = await screen.findByLabelText('Runs: 4');
    const ready = await screen.findByText('Everything is ready');
    expect(statistics.compareDocumentPosition(ready) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const footer = within(screen.getByRole('contentinfo'));
    const links = ['Stats', 'Runs', 'Backlogs', 'Settings', 'Connections'].map((name) =>
      footer.getByRole('link', { name }).getAttribute('href'),
    );
    expect(links).toEqual(['/stats', '/', '/backlogs', '/settings', '/connections']);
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

  it('asks the server for the statistics once and applies a part of changes with no read', async () => {
    renderPage();
    await screen.findByLabelText('Runs: 4');

    act(() =>
      receive('stats', { days: 30, part: { changed: { totals: { ...statsView().totals, runs: 7 } }, removed: [] } }),
    );

    expect(screen.getByLabelText('Runs: 7')).toBeInTheDocument();
    expect(emitted.mock.calls.filter(([event]) => event === 'stats')).toEqual([
      ['stats', { days: 30, tz: expect.any(Number) }],
    ]);
  });
});
