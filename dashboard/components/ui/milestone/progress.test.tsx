import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewBlock } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { MERGE_MODE_WORDS } from './merge-mode-words';
import { MilestoneProgress } from './progress';

const scope = overviewScopes()[0];
const active = scope.milestones[1].block;

function progress(over: { block?: OverviewBlock; paused?: boolean; mergeMode?: 'green' | 'ok' } = {}) {
  const { block = active, paused = false, mergeMode = 'green' } = over;
  return render(
    <MilestoneProgress block={block} mergeMode={mergeMode} paused={paused} actions={<button>Act</button>} />,
  );
}

const finished: OverviewBlock = { ...active, time: { ...active.time, finished: true } };
const notStarted: OverviewBlock = { ...active, time: { ...active.time, startedAt: null } };

describe('MilestoneProgress', () => {
  beforeEach(() => {
    // The open fixture milestone started 5 days before this instant and ends in 5 days.
    vi.useFakeTimers({ now: Date.parse('2026-01-07T08:00:00.000Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('says In progress with its working icon, and holds the actions it is given', () => {
    progress();
    expect(screen.getByRole('heading', { name: 'In progress' })).toBeInTheDocument();
    expect(screen.getByLabelText('In progress')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Act' })).toBeInTheDocument();
  });

  it('draws the aside on the merge mode line, and nothing there without one', () => {
    const { unmount } = render(
      <MilestoneProgress block={active} mergeMode="green" paused={false} aside={<a href="/r">report</a>} />,
    );
    const line = screen.getByText(MERGE_MODE_WORDS.green).parentElement as HTMLElement;
    expect(line).toContainElement(screen.getByRole('link', { name: 'report' }));
    unmount();
    progress();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('says Paused when the backlog is paused and the milestone has started', () => {
    progress({ paused: true });
    expect(screen.getByRole('heading', { name: 'Paused' })).toBeInTheDocument();
    expect(screen.getByLabelText('Paused')).toBeInTheDocument();
  });

  it('says Done or Not started in a paused backlog for a finished or a not started milestone', () => {
    const { unmount } = progress({ paused: true, block: finished });
    expect(screen.getByRole('heading', { name: 'Done' })).toBeInTheDocument();
    unmount();
    progress({ paused: true, block: notStarted });
    expect(screen.getByRole('heading', { name: 'Not started' })).toBeInTheDocument();
  });

  it('keeps the time left as sent in a paused backlog while the page clock moves on', () => {
    progress({ paused: true });
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByText('120 h 0 min').parentElement).toHaveTextContent('about 120 h 0 min left');
  });

  it('says Done for a finished milestone and Not started for one that has not begun', () => {
    const { unmount } = progress({ block: finished });
    expect(screen.getByRole('heading', { name: 'Done' })).toBeInTheDocument();
    unmount();
    progress({ block: notStarted });
    expect(screen.getByRole('heading', { name: 'Not started' })).toBeInTheDocument();
  });

  it('shows money and time left, and hides them only on an active milestone that has not started', () => {
    const { unmount } = render(
      <MilestoneProgress block={notStarted} status="active" mergeMode="green" paused={false} />,
    );
    expect(screen.queryByText(/so far/)).not.toBeInTheDocument();
    expect(screen.queryByText(/left$|no estimate/)).not.toBeInTheDocument();
    unmount();
    render(<MilestoneProgress block={notStarted} status="queued" mergeMode="green" paused={false} />);
    expect(screen.getByText(/so far/)).toBeInTheDocument();
  });

  it('draws the ring of merged, running and the rest, with the percent and merged in its middle', () => {
    progress();
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByText('merged')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Tasks: merged 10, running 4, waiting 8' })).toBeInTheDocument();
    expect(screen.getAllByTestId('segment').map((segment) => segment.getAttribute('data-key'))).toEqual([
      'merged',
      'running',
      'waiting',
    ]);
  });

  it('shows merged of total, running, money so far and time left beside it', () => {
    progress();
    expect(screen.getByText('10').parentElement).toHaveTextContent('10 of 22 merged');
    expect(screen.getByText('4').parentElement).toHaveTextContent('4 running');
    expect(screen.getByText(/^\$84\.\d\d/).parentElement).toHaveTextContent(/so far$/);
    expect(screen.getByText('120 h 0 min').parentElement).toHaveTextContent('about 120 h 0 min left');
  });

  it('counts the time left down with the page clock from the sent end time, with no new props', () => {
    progress();
    expect(screen.getByText('120 h 0 min')).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(10 * 60_000));

    expect(screen.getByText('119 h 50 min').parentElement).toHaveTextContent('about 119 h 50 min left');
  });

  it('says the no-estimate words when no time is left to tell', () => {
    progress({ block: { ...active, time: { ...active.time, leftMs: null, noEstimate: 'no estimate yet' } } });
    expect(screen.getByText('no estimate yet')).toBeInTheDocument();
  });

  it('says the merge mode below', () => {
    const { unmount } = progress();
    expect(screen.getByText('Merges on green')).toBeInTheDocument();
    unmount();
    progress({ mergeMode: 'ok' });
    expect(screen.getByText('Waits for your OK')).toBeInTheDocument();
  });

  it('shows the summed counts of All milestones', () => {
    progress({ block: scope.all });
    expect(screen.getByText(String(scope.all.tasks.merged)).parentElement).toHaveTextContent(
      `${scope.all.tasks.merged} of ${scope.all.tasks.total} merged`,
    );
    expect(screen.getByText(`${scope.all.tasks.percent}%`)).toBeInTheDocument();
  });
});
