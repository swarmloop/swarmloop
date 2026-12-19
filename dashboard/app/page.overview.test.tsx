import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewTime } from '@contract/api';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
import { listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getDoneLately, getFlow, getOverview, getReadiness, listRuns } from '../lib/endpoints/endpoints';
import { receive } from '../test/environment/fake-socket';
import { overviewView } from '../test/fixtures/overview-fixtures';
import { overviewScopes } from '../test/fixtures/overview-scopes';
import { listRunsFrom, runsPage } from '../test/fixtures/runs-page';
import { QueryWrapper } from '../test/render/query-wrapper';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
  getOverview: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const answer = () => ({ ...overviewView(), range: 'all' as const, scopes: overviewScopes() });

function open(query: string): void {
  window.history.pushState(null, '', `/${query}`);
  render(
    <Shell onNewRun={vi.fn()}>
      <ReadinessProvider>
        <HomePage />
      </ReadinessProvider>
    </Shell>,
    { wrapper: QueryWrapper },
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(getFlow).mockReset();
  vi.mocked(getDoneLately).mockResolvedValue([]);
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getOverview).mockResolvedValue(answer());
});

describe('Overview page', () => {
  it('shows the milestone the URL names: its title, goal and blocks', async () => {
    open('?backlog=inshop-crm-legacy-rewrite&milestone=2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByText('Rebuild the monthly reports.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sent back before main' })).toBeInTheDocument();
    expect(screen.getByText('0 of 9 merged')).toBeInTheDocument();
  });

  it('writes the URL words for All milestones and then All backlogs and shows the summed blocks', async () => {
    const user = userEvent.setup();
    open('?backlog=inshop-crm-legacy-rewrite&milestone=1');
    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    expect(screen.getByText('10 of 22 merged')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All milestones' }));
    expect(window.location.search).toBe('?backlog=inshop-crm-legacy-rewrite&milestone=all');
    expect(await screen.findByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All backlogs' }));
    expect(window.location.search).toBe('?backlog=all');
    expect(await screen.findByRole('heading', { level: 1, name: 'All backlogs' })).toBeInTheDocument();
    expect(screen.getByText('28 of 49 merged')).toBeInTheDocument();
  });

  it('shows each pick of a milestone and a backlog in every block, and All milestones sums them', async () => {
    const user = userEvent.setup();
    const next = answer();
    next.scopes[1].working = {
      count: 1,
      runs: [{ key: 'swarm-1', title: 'Tune the ring', usd: 1.25, sentBack: 0, steps: null, subtasks: null }],
    };
    vi.mocked(getOverview).mockResolvedValue(next);
    const counts = () => screen.getByText(/of them epics with/);

    open('');
    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    expect(screen.getByText('Move the deals to the new CRM.')).toBeInTheDocument();
    expect(counts()).toHaveTextContent('22 tasks, 3 of them epics with 14 subtasks');
    expect(screen.getByText('10 of 22 merged')).toBeInTheDocument();
    expect(screen.getByText('120 h 00 min')).toBeInTheDocument();
    expect(screen.getByText('$84.20')).toBeInTheDocument();
    expect(screen.getByText('26')).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'M2 · not started' }));
    expect(window.location.search).toBe('?milestone=2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(counts()).toHaveTextContent('9 tasks, 3 of them epics with 14 subtasks');
    expect(screen.getByText('0 of 9 merged')).toBeInTheDocument();
    expect(screen.getByText('Not started yet')).toBeInTheDocument();
    expect(screen.getByText('No finished epics yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing was sent back')).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All milestones' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();
    expect(counts()).toHaveTextContent('49 tasks, 3 of them epics with 14 subtasks');
    expect(screen.getByText('28 of 49 merged')).toBeInTheDocument();
    expect(screen.getByText('624 h 00 min')).toBeInTheDocument();
    expect(screen.getByText('$215.80')).toBeInTheDocument();
    expect(screen.getByText('64')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'swarmloop 85%' }));
    expect(window.location.search).toBe('?backlog=swarmloop');
    expect(await screen.findByRole('heading', { level: 1, name: 'One look' })).toBeInTheDocument();
    expect(counts()).toHaveTextContent('20 tasks, 3 of them epics with 14 subtasks');
    expect(screen.getByText('17 of 20 merged')).toBeInTheDocument();
    expect(screen.getByText('Tune the ring')).toBeInTheDocument();
    expect(screen.getByText('1 task ·')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Sync the deal stages');
  });

  it('updates the ring when an overview event arrives', async () => {
    open('?backlog=swarmloop');
    expect(await screen.findByText('17 of 20 merged')).toBeInTheDocument();
    const next = answer();
    const pick = next.scopes[1].milestones[0];
    pick.block.tasks = { ...pick.block.tasks, merged: 19, running: 0, waiting: 1, percent: 95 };
    act(() => receive('overview', { range: 'week', part: { view: next } }));
    expect(await screen.findByText('19 of 20 merged')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Tasks: merged 19/ })).toBeInTheDocument();
  });

  it('shows the stored estimate of an overview event live: no estimate, then a new time left', async () => {
    open('?backlog=swarmloop');
    expect(await screen.findByText(/^done about /)).toBeInTheDocument();
    expect(screen.getByText(/^running · about/)).toHaveTextContent('running · about 120 h left');
    const send = (time: Partial<OverviewTime>): void => {
      const next = answer();
      const pick = next.scopes[1].milestones[0];
      pick.block.time = { ...pick.block.time, ...time };
      act(() => receive('overview', { range: 'week', part: { view: next } }));
    };

    send({ leftMs: null, endAt: null, percentOfTime: null, noEstimate: 'takes longer than usual' });
    expect(await screen.findByText('running · takes longer than usual')).toBeInTheDocument();
    expect(screen.queryByText(/^done about /)).not.toBeInTheDocument();

    send({ leftMs: 2 * 3_600_000 });
    expect(await screen.findByText(/^running · about/)).toHaveTextContent('running · about 2 h left');
    expect(screen.queryByText('running · takes longer than usual')).not.toBeInTheDocument();
  });

  it('links to the backlog, the planner chat, all statistics and the active runs', async () => {
    open('?backlog=swarmloop');
    await screen.findByRole('heading', { level: 1, name: 'One look' });
    const links = within(screen.getByRole('navigation', { name: 'Links' }));
    expect(links.getByRole('link', { name: 'Backlog' })).toHaveAttribute('href', '/backlogs/swarmloop');
    expect(links.getByRole('link', { name: 'Planner chat' })).toHaveAttribute(
      'href',
      '/?backlog=swarmloop&planner=swarmloop',
    );
    expect(links.getByRole('link', { name: 'All statistics' })).toHaveAttribute('href', '/stats');
    expect(screen.getByRole('heading', { name: 'Working now' })).toBeInTheDocument();
    expect(screen.getByText('4 tasks ·')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute('href', '/?backlog=swarmloop&show=active');
  });

  it('says "1 task" when the server counts one running task', async () => {
    const next = answer();
    next.scopes[1].working = { ...next.scopes[1].working, count: 1 };
    vi.mocked(getOverview).mockResolvedValue(next);
    open('?backlog=swarmloop');
    expect(await screen.findByText('1 task ·')).toBeInTheDocument();
  });

  it('links All backlogs to the backlog list and the planner without a name', async () => {
    open('?backlog=all');
    await screen.findByRole('heading', { level: 1, name: 'All backlogs' });
    expect(screen.getByRole('link', { name: 'Backlog' })).toHaveAttribute('href', '/backlogs');
    expect(screen.getByRole('link', { name: 'Planner chat' })).toHaveAttribute('href', '/?backlog=all&planner=');
  });

  it('shows only the links when the answer holds no scope', async () => {
    vi.mocked(getOverview).mockResolvedValue({ ...answer(), scopes: [] });
    open('');
    act(() => receive('runs', runsPage([], { part: 'active' })));
    expect(await screen.findByRole('link', { name: 'All statistics' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});
