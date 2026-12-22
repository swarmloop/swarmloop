import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listBacklogs } from '../../../../lib/endpoints/backlog-endpoints';
import { getFlow, listRuns } from '../../../../lib/endpoints/endpoints';
import { proposedMilestoneBacklog, summaryOf } from '../../../../test/fixtures/backlog-fixtures';
import { failedRun, questionRun, subtaskRun } from '../../../../test/fixtures/overview-fixtures';
import type { BacklogView } from '@contract/backlog/backlog';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { receive, resetFakeSocket } from '../../../../test/environment/fake-socket';
import type { runsPage } from '../../../../test/fixtures/runs-page';
import { runsMessage } from '../../../../test/fixtures/runs-page';
import { NeedsYou } from './needs-you';
import { PartsWrapper } from '../test-wrapper.spec-helpers';

vi.mock('../../../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), getFlow: vi.fn() }));
vi.mock('../../../../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

type Rows = Parameters<typeof runsPage>[0];

/** A run a planner passed on to a person: its card is a Resume one. */
function passedOn(key: string) {
  return questionRun(key, { stateReason: { code: 'PASSED_ON', message: 'Passed on to you', on: 'person' } });
}

/** The runs `load` gives the live list once the section is on the page. */
let pending: Rows = [];

/** The runs the live list holds: the `runs` message every socket gets when it connects. */
function listed(runs: Rows): void {
  act(() => receive('runs', runsMessage(runs)));
}

/** The backlogs the list answers; the live list gets the runs once the section is on the page. */
function load(runs: Rows, backlogs: BacklogView[] = []): void {
  vi.mocked(listBacklogs).mockResolvedValue(backlogs.map(summaryOf));
  pending = runs;
}

function renderNeedsYou() {
  const view = render(<NeedsYou />, { wrapper: PartsWrapper });
  listed(pending);
  return view;
}

beforeEach(() => {
  vi.resetAllMocks();
  resetFakeSocket();
  pending = [];
});

describe('NeedsYou', () => {
  it('shows a waiting question with its Answer button to the run', async () => {
    load([questionRun('ask-1')]);
    renderNeedsYou();
    const button = await screen.findByRole('link', { name: 'Answer' });
    expect(button).toHaveAttribute('href', '/runs/ask-1');
    expect(screen.getByText('Title of ask-1')).toBeInTheDocument();
  });

  it('shows a run a planner passed on to a person with its Resume button', async () => {
    load([passedOn('bad-1')]);
    renderNeedsYou();
    expect(await screen.findByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/runs/bad-1');
    expect(screen.queryByRole('link', { name: 'Answer' })).not.toBeInTheDocument();
  });

  it('shows no card for a failure its planner holds', async () => {
    load([failedRun('bad-1')]);
    const { container } = renderNeedsYou();
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows a run waiting on a git sign-in problem with its Resume button to the run', async () => {
    load([questionRun('auth', { stateReason: { code: ERROR_CODES.GIT_AUTH, message: 'git sign-in failed' } })]);
    renderNeedsYou();
    expect(await screen.findByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/runs/auth');
    expect(screen.getAllByText('Title of auth')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Answer' })).not.toBeInTheDocument();
  });

  it('shows a proposed milestone with its Open button to the backlog', async () => {
    load([], [proposedMilestoneBacklog('shop')]);
    renderNeedsYou();
    expect(await screen.findByRole('link', { name: 'Open' })).toHaveAttribute('href', '/backlogs/shop');
  });

  it('shows three cards in order and `+1 more` to the run list for the rest', async () => {
    load([questionRun('ask-1'), passedOn('bad-1'), passedOn('bad-2')], [proposedMilestoneBacklog('shop')]);
    renderNeedsYou();
    await screen.findByText('+1 more');
    const buttons = screen
      .getAllByRole('link')
      .filter((link) => ['Answer', 'Resume', 'Open'].includes(link.textContent ?? ''));
    expect(buttons.map((button) => button.textContent)).toEqual(['Answer', 'Resume', 'Resume']);
    expect(screen.getByText('+1 more')).toHaveAttribute('href', '/');
  });

  it('never shows a subtask on its own', async () => {
    load([passedOn('epic-1'), subtaskRun('sub-1', 'epic-1', { state: 'failed', status: 'failed' })]);
    renderNeedsYou();
    const region = await screen.findByRole('region', { name: 'Needs you' });
    await screen.findByRole('link', { name: 'Resume' });
    expect(within(region).getAllByRole('link', { name: 'Resume' })).toHaveLength(1);
  });

  it('renders nothing when nobody is needed', async () => {
    load([]);
    const { container } = renderNeedsYou();
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows placeholders until the live list has arrived', async () => {
    load([questionRun('ask-1')]);
    render(<NeedsYou />, { wrapper: PartsWrapper });
    expect(screen.getAllByTestId('needs-placeholder')).not.toHaveLength(0);
    listed([questionRun('ask-1')]);
    expect(await screen.findByRole('link', { name: 'Answer' })).toBeInTheDocument();
  });

  it('follows a rows part of the live list and reads no run list', async () => {
    load([questionRun('ask-1')]);
    renderNeedsYou();
    await screen.findByRole('link', { name: 'Answer' });

    act(() =>
      receive('runs', {
        query: { part: 'active', q: '' },
        rows: { changed: [passedOn('ask-1')], removed: [], order: ['ask-1'] },
      }),
    );

    expect(await screen.findByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/runs/ask-1');
    expect(screen.queryByRole('link', { name: 'Answer' })).not.toBeInTheDocument();
    expect(listRuns).not.toHaveBeenCalled();
    expect(getFlow).not.toHaveBeenCalled();
  });

  it('shows a line when the backlogs cannot be read', async () => {
    load([]);
    vi.mocked(listBacklogs).mockRejectedValue(new Error('down'));
    renderNeedsYou();
    expect(await screen.findByText('Could not load what needs you.')).toBeInTheDocument();
  });

  it('keeps the placeholders until the backlogs arrive', () => {
    load([questionRun('ask-1')]);
    vi.mocked(listBacklogs).mockReturnValue(new Promise(() => undefined));
    renderNeedsYou();
    expect(screen.getAllByTestId('needs-placeholder')).not.toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Answer' })).not.toBeInTheDocument();
  });
});
