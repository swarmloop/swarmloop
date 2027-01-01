import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewTime } from '@contract/api';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
import {
  getBacklog,
  getBacklogChat,
  getBacklogFigures,
  getBacklogSubtasks,
  listBacklogs,
} from '../lib/endpoints/backlog-endpoints';
import { getFlow, getOverview, getReadiness, getSession, listRuns } from '../lib/endpoints/endpoints';
import { receive } from '../test/environment/fake-socket';
import { backlogChatView, backlogView } from '../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { overviewView } from '../test/fixtures/overview-fixtures';
import { overviewScopes } from '../test/fixtures/overview-scopes';
import { listRunsFrom, runsMessage } from '../test/fixtures/runs-page';
import { QueryWrapper } from '../test/render/query-wrapper';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getOverview: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklogFigures: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogSubtasks: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

/** The progress card, which is drawn when the backlog's view is read. */
const progress = () => screen.getByRole('region', { name: 'Milestone progress' });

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
  // The open milestone of the fixture started 5 days before this instant and ends in 5 days; its last merge was 2 h 33 min before 12:00.
  vi.useFakeTimers({ now: Date.parse('2026-01-07T08:00:00.000Z'), toFake: ['Date'] });
  window.localStorage.clear();
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(getFlow).mockReset();
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, owner: 'ada' }));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getOverview).mockResolvedValue(answer());
});

afterEach(() => vi.useRealTimers());

describe('Overview page', () => {
  it('draws the card with neither Delete backlog nor the newest report link, though the owner is signed in and a task closed a requirement', async () => {
    open('?in=inshop-crm-legacy-rewrite&milestone=1');
    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    await screen.findByRole('button', { name: 'Pause' });

    expect(within(progress()).queryByRole('button', { name: 'Delete backlog' })).toBeNull();
    expect(within(progress()).queryByRole('link', { name: /^Newest report of/ })).toBeNull();
  });

  it('shows the milestone the URL names: its title, goal and blocks', async () => {
    open('?in=inshop-crm-legacy-rewrite&milestone=2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByText('Rebuild the monthly reports.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sent back before main' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('0 of 9 merged');
  });

  it('writes the URL word for All milestones and shows the summed blocks, with no backlog pill row', async () => {
    const user = userEvent.setup();
    open('?in=inshop-crm-legacy-rewrite&milestone=1');
    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('10 of 22 merged');

    await user.click(screen.getByRole('button', { name: 'All milestones' }));
    expect(window.location.search).toBe('?in=inshop-crm-legacy-rewrite&milestone=all');
    expect(await screen.findByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('28 of 49 merged');
    expect(screen.queryByRole('button', { name: /^All backlogs/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^swarmloop 85%/ })).toBeNull();
  });

  it('shows each pick of a milestone in every block, and All milestones sums them', async () => {
    const user = userEvent.setup();
    const counts = () => screen.getByText(/of them epics with/);

    open('');
    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    expect(screen.getByText('Move the deals to the new CRM.')).toBeInTheDocument();
    expect(counts()).toHaveTextContent('22 tasks, 3 of them epics with 14 subtasks');
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('10 of 22 merged');
    expect(screen.getByText('120 h 00 min')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Money' })).getByText('$84.20')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('$84.20 so far');
    expect(screen.getByText('26')).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'M2 · not started' }));
    expect(window.location.search).toBe('?milestone=2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(counts()).toHaveTextContent('9 tasks, 3 of them epics with 14 subtasks');
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('0 of 9 merged');
    expect(screen.getByText('Not started yet')).toBeInTheDocument();
    expect(screen.getByText('No finished epics yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing was sent back')).toBeInTheDocument();
    expect(screen.getByText('Sync the deal stages')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All milestones' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();
    expect(counts()).toHaveTextContent('49 tasks, 3 of them epics with 14 subtasks');
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('28 of 49 merged');
    expect(screen.getByText('624 h 00 min')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Money' })).getByText('$215.80')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('$215.80 so far');
    expect(screen.getByText('64')).toBeInTheDocument();
  });

  it('shows the backlog the `in` word selects in every block', async () => {
    const next = answer();
    next.scopes[1].working = {
      count: 1,
      runs: [
        {
          key: 'swarm-1',
          title: 'Tune the ring',
          slug: null,
          startedAt: '2026-12-01T08:00:00.000Z',
          usd: 1.25,
          sentBack: 0,
          steps: null,
          subtasks: null,
        },
      ],
    };
    vi.mocked(getOverview).mockResolvedValue(next);
    open('?in=swarmloop');
    expect(await screen.findByRole('heading', { level: 1, name: 'One look' })).toBeInTheDocument();
    expect(screen.getByText(/of them epics with/)).toHaveTextContent('20 tasks, 3 of them epics with 14 subtasks');
    expect(await screen.findByRole('region', { name: 'Milestone progress' })).toHaveTextContent('17 of 20 merged');
    expect(screen.getByText('Tune the ring')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Working now 1' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Sync the deal stages');
  });

  it('updates the ring when an overview event arrives', async () => {
    open('?in=swarmloop');
    await waitFor(() => expect(progress()).toHaveTextContent('17 of 20 merged'));
    const next = answer();
    const pick = next.scopes[1].milestones[0];
    pick.block.tasks = { ...pick.block.tasks, merged: 19, running: 0, waiting: 1, percent: 95 };
    act(() => receive('overview', { range: 'week', part: { view: next } }));
    await waitFor(() => expect(progress()).toHaveTextContent('19 of 20 merged'));
    expect(screen.getByRole('img', { name: /^Tasks: merged 19/ })).toBeInTheDocument();
  });

  it('shows the stored estimate of an overview event live: no estimate, then a new time left', async () => {
    open('?in=swarmloop');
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

    send({ endAt: new Date(Date.now() + 2 * 3_600_000).toISOString() });
    expect(await screen.findByText(/^running · about/)).toHaveTextContent('running · about 2 h left');
    expect(screen.queryByText('running · takes longer than usual')).not.toBeInTheDocument();
  });

  it('links see all to the active runs and has no links at its foot', async () => {
    open('?in=swarmloop');
    await screen.findByRole('heading', { level: 1, name: 'One look' });
    expect(screen.queryByRole('navigation', { name: 'Links' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Working now 4' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'see all' })).toHaveAttribute(
      'href',
      '/runs?show=active&backlog=swarmloop',
    );
  });

  it('draws one Working now heading, from the card, and unfolds an epic into its subtasks', async () => {
    vi.mocked(getBacklogSubtasks).mockResolvedValue([
      {
        title: 'Wire the unfold',
        state: 'working',
        status: 'running',
        step: null,
        runKey: 'swarm-9',
        usd: 2.5,
        elapsedMs: 1000,
      },
    ]);
    open('?in=inshop-crm-legacy-rewrite');
    await screen.findByRole('heading', { name: /^Working now/ });
    expect(screen.getAllByRole('heading', { name: /^Working now/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Show subtasks of Move the contact history' }));
    expect(await screen.findByText('Wire the unfold')).toBeInTheDocument();
    expect(getBacklogSubtasks).toHaveBeenCalledWith('inshop-crm-legacy-rewrite', 'move-contact-history');
  });

  it('draws the merge mode from the backlog view, with Pause for a signed-in person', async () => {
    vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, mergeMode: 'ok' }));
    open('?in=inshop-crm-legacy-rewrite');
    const card = await screen.findByRole('region', { name: 'Milestone progress' });
    expect(card).toHaveTextContent('Waits for your OK');
    expect(within(card).getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('reads a pause and a resume from the scope of one live change: the card, its button and the chip, with no reload', async () => {
    open('?in=inshop-crm-legacy-rewrite');
    const card = await screen.findByRole('region', { name: 'Milestone progress' });
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    const send = (paused: boolean): void => {
      const next = answer();
      next.scopes[0].paused = paused;
      act(() => receive('overview', { range: 'week', part: { view: next } }));
    };

    send(true);
    await waitFor(() => expect(within(card).getByRole('heading', { name: 'Paused' })).toBeInTheDocument());
    expect(within(card).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(screen.getByText('Paused', { selector: '.MuiChip-label' })).toBeInTheDocument();
    expect(screen.getByText(/^paused · about/)).toBeInTheDocument();
    expect(screen.queryByText(/^done about /)).not.toBeInTheDocument();

    send(false);
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    expect(within(card).getByRole('heading', { name: 'In progress' })).toBeInTheDocument();
    expect(screen.getByText(/^running · about/)).toBeInTheDocument();
    expect(getBacklog).toHaveBeenCalledTimes(1);
  });

  it('shows Start of a proposed milestone to the owner of the backlog only', async () => {
    const next = answer();
    next.scopes[0].milestones[2].status = 'proposed';
    vi.mocked(getOverview).mockResolvedValue(next);
    vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, owner: 'grace' }));
    open('?in=inshop-crm-legacy-rewrite&milestone=2');
    const card = await screen.findByRole('region', { name: 'Milestone progress' });
    await waitFor(() => expect(card).toHaveTextContent('Merges on green'));
    expect(within(card).queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it('shows Start of a proposed milestone to the signed-in owner', async () => {
    const next = answer();
    next.scopes[0].milestones[2].status = 'proposed';
    vi.mocked(getOverview).mockResolvedValue(next);
    open('?in=inshop-crm-legacy-rewrite&milestone=2');
    const card = await screen.findByRole('region', { name: 'Milestone progress' });
    expect(await within(card).findByRole('button', { name: 'Start' })).toBeInTheDocument();
  });

  it('counts the running tasks the server counts in the Working now label', async () => {
    const next = answer();
    next.scopes[1].working = { ...next.scopes[1].working, count: 1 };
    vi.mocked(getOverview).mockResolvedValue(next);
    open('?in=swarmloop');
    expect(await screen.findByRole('heading', { name: 'Working now 1' })).toBeInTheDocument();
  });

  it('shows only the empty state when the answer holds no scope', async () => {
    vi.mocked(getOverview).mockResolvedValue({ ...answer(), scopes: [] });
    open('');
    act(() => receive('runs', runsMessage([])));
    expect(await screen.findByText(/No runs yet/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });

  it('shows the star strip for the shown backlog once the session gives a source address', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'ada', sourceUrl: 'https://source.example/swarmloop' });
    open('?in=swarmloop');
    expect(await screen.findByRole('region', { name: 'Star on GitHub' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'One look' })).toBeInTheDocument();
  });
});
