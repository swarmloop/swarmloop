import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatsRangeWord, StatsRowsQuery } from '@contract/views/stats';
import { Shell } from '../../features/shell';
import { listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { getReadiness, getStatsRows } from '../../lib/endpoints/endpoints';
import { emitted, receive } from '../../test/environment/fake-socket';
import { statsPageOf, statsRowsAnswer } from '../../test/fixtures/stats-answers';
import { STATS_PAGE_30_DAYS } from '../../test/fixtures/stats-page-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import StatsPage from './page';

vi.mock('../../lib/endpoints/endpoints', () => ({ getReadiness: vi.fn(), getStatsRows: vi.fn() }));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** The rows query as the server reads it from its address. */
function answerRows(query: StatsRowsQuery) {
  const { bucket, unit, ...rest } = query;
  const search = new URLSearchParams(
    Object.entries({ ...rest, all: String(query.all) }).map(([k, v]) => [k, String(v)]),
  );
  if (bucket !== undefined) search.set('bucket', bucket);
  if (unit !== undefined) search.set('unit', unit);
  return statsRowsAnswer(search);
}

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getStatsRows).mockImplementation(async (query) => answerRows(query));
  window.localStorage.clear();
  window.history.pushState(null, '', '/stats');
});

/** The page at an address; nothing is answered until the test answers the watch. */
function renderPage(address = '/stats') {
  window.history.pushState(null, '', address);
  return render(
    <Shell onNewRun={vi.fn()}>
      <StatsPage />
    </Shell>,
    { wrapper: QueryWrapper },
  );
}

/** The server's answer to the watch of a range: the whole page first. */
function answerWatch(range: StatsRangeWord = '30d'): void {
  act(() => receive('stats', { range, part: { view: statsPageOf(range) } }));
}

/** The watches the page sent, as [range, tz] pairs; `null` for an unwatch. */
function watchesSent(): unknown[] {
  return emitted.mock.calls.filter(([event]) => event === 'stats').map(([, query]) => query);
}

describe('StatsOverview', () => {
  it('shows a skeleton until the page of the chosen range arrives, with one watch and no read', async () => {
    renderPage();
    expect(screen.getAllByTestId('stats-skeleton')).not.toHaveLength(0);

    answerWatch();

    expect(await screen.findByRole('button', { name: /Tasks done/ })).toBeInTheDocument();
    expect(screen.queryByTestId('stats-skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Spent/ })).toHaveAttribute('aria-pressed', 'true');
    expect(watchesSent()).toEqual([{ range: '30d', tz: expect.any(Number) }]);
    expect(getStatsRows).not.toHaveBeenCalled();
  });

  it('shows the failure with Retry, which watches again', async () => {
    renderPage();
    act(() => receive('stats', { range: '30d', failed: 'the database is busy' }));

    expect(screen.getByText('Statistics are not available: the database is busy')).toBeInTheDocument();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Retry' }));

    expect(watchesSent()).toEqual([
      { range: '30d', tz: expect.any(Number) },
      { range: '30d', tz: expect.any(Number) },
    ]);
  });

  it('keeps the figures under the failure when a later live pass fails, with Retry', async () => {
    renderPage();
    answerWatch();
    expect(await screen.findByRole('button', { name: /Tasks done/ })).toBeInTheDocument();

    act(() => receive('stats', { range: '30d', failed: 'the database is busy' }));

    expect(screen.getByText('Statistics are not available: the database is busy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tasks done/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('unwatches the Stats when the page is left', () => {
    const { unmount } = renderPage();
    answerWatch();
    unmount();
    expect(watchesSent().at(-1)).toBeNull();
  });

  it('writes the range, figure, spend, back and sort as history entries, one each', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    answerWatch();
    const push = vi.spyOn(window.history, 'pushState');

    await user.click(screen.getByRole('button', { name: '7 days' }));
    expect(window.location.search).toBe('?range=7d');
    answerWatch('7d');
    await user.click(await screen.findByRole('button', { name: /Tasks done/ }));
    expect(window.location.search).toBe('?range=7d&figure=tasks');
    await user.click(screen.getByRole('button', { name: 'Model' }));
    expect(window.location.search).toBe('?range=7d&figure=tasks&spend=model');
    await user.click(screen.getByRole('button', { name: 'Checks' }));
    expect(window.location.search).toBe('?range=7d&figure=tasks&spend=model&back=checks');
    await user.click(screen.getByRole('button', { name: 'Time' }));
    expect(window.location.search).toBe('?range=7d&figure=tasks&spend=model&back=checks&sort=time');

    expect(push).toHaveBeenCalledTimes(5);
  });

  it('shows the tasks of a picked bar, reads them, and goes back to all runs', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage('/stats?figure=tasks');
    answerWatch();
    const { keys, tasks } = STATS_PAGE_30_DAYS.buckets;
    const key = keys.find((_, index) => tasks[index] > 0)!;

    await user.click(await screen.findByTestId(`bar-${key}`));

    expect(window.location.search).toBe(`?figure=tasks&at=${key}`);
    expect(await screen.findByRole('button', { name: 'Back to all runs' })).toBeInTheDocument();
    expect(getStatsRows).toHaveBeenCalledWith(expect.objectContaining({ bucket: key }));

    await user.click(screen.getByRole('button', { name: 'Back to all runs' }));
    expect(window.location.search).toBe('?figure=tasks');
  });

  it('shows a row under its title and opens its run from it', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    answerWatch();
    const row = STATS_PAGE_30_DAYS.rows.rows[0];

    await user.click(await screen.findByText(row.title));

    expect(window.location.pathname).toBe(`/runs/${row.key}`);
  });

  it('shows every row on Show all, and a failed read says so with Retry', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    answerWatch();

    vi.mocked(getStatsRows).mockRejectedValueOnce(new Error('the database is busy'));
    await user.click(await screen.findByRole('button', { name: /Show all \d+ runs/ }));
    expect(getStatsRows).toHaveBeenCalledWith(expect.objectContaining({ all: true }));
    expect(await screen.findByText('The runs could not be read: the database is busy')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Show fewer' })).toBeInTheDocument();
  });

  it('shows no comparison for All time', async () => {
    renderPage('/stats?range=all');
    answerWatch('all');

    expect(await screen.findByRole('button', { name: /Tasks done/ })).toBeInTheDocument();
    expect(screen.queryByText(/^previous /)).not.toBeInTheDocument();
  });

  it('shows Server stalls for the statistics anchor, and Spent or another range can be chosen there', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage('/stats#statistics');
    answerWatch();

    expect(await screen.findByRole('button', { name: /Server stalls/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /^Spent/ }));
    expect(window.location.search).toBe('?figure=spent');
    expect(screen.getByRole('button', { name: /^Spent/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '7 days' }));
    expect(window.location.search).toBe('?range=7d');
  });
});

describe('the foot of the Stats page', () => {
  it('shows the readiness line after the statistics, and the links to the other pages without Stats', async () => {
    renderPage();
    answerWatch();
    const statistics = await screen.findByRole('region', { name: 'Statistics' });
    const ready = await screen.findByText('Everything is ready');

    expect(statistics.compareDocumentPosition(ready) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const footer = within(screen.getByRole('contentinfo'));
    const links = ['Runs', 'Backlogs', 'Settings', 'Connections'].map((name) =>
      footer.getByRole('link', { name }).getAttribute('href'),
    );
    expect(links).toEqual(['/', '/backlogs', '/settings', '/connections']);
    expect(footer.queryByRole('link', { name: 'Stats' })).not.toBeInTheDocument();
  });
});
