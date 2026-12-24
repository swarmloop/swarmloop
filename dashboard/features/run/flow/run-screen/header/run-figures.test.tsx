import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { flowView } from '../../../../../test/fixtures/fixtures';
import { RunFigures } from './run-figures';

const STARTED = '2026-11-12T10:05:00.000Z';

function figures(overrides: Parameters<typeof flowView>[0] = {}, openMs = 0, now = Date.parse(STARTED)) {
  return render(<RunFigures flow={flowView(overrides)} openMs={openMs} now={now} />);
}

function cell(caption: string): HTMLElement {
  return screen.getByText(caption).parentElement as HTMLElement;
}

describe('RunFigures', () => {
  it('shows Time with the open step and since when the run runs', () => {
    figures(
      {
        metrics: { ...flowView().metrics, durationMs: 3_600_000 },
        launches: [{ phases: [], fromStep: null, createdAt: STARTED }],
      },
      120_000,
    );

    expect(within(cell('Time')).getByText('1 h 2 min')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(cell('Time')).toHaveTextContent(/^Time1 h 2 minrunning since \d\d:\d\d$/);
  });

  it('shows Cost with the tokens under it', () => {
    figures({ metrics: { ...flowView().metrics, usd: 10.321, tokens: 14_200_000 } });

    expect(cell('Cost')).toHaveTextContent('$10.32');
    expect(cell('Cost')).toHaveTextContent('14.2M tokens');
  });

  it('shows the money of the whole epic and what its tasks cost', async () => {
    const user = userEvent.setup({ delay: null });
    figures({
      tasks: [],
      epic: { usd: 33.52, durationMs: 4 * 3_600_000, workedMs: 3 * 3_600_000 },
      metrics: { ...flowView().metrics, usd: 11.12 },
    });

    expect(cell('Cost')).toHaveTextContent('$33.52');
    expect(cell('Cost')).toHaveTextContent('$22.40 in its tasks');
    expect(cell('Time')).toHaveTextContent('4 h 0 min');
    await user.hover(screen.getByText('$33.52'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('epic $11.12 + 0 tasks $22.40');
  });

  it('shows Left with the estimate and when it ends, and leaves it out without an estimate', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const doneAt = new Date(now + 85 * 60_000).toISOString();
    const { unmount } = figures({ eta: { leftMs: 85 * 60_000, doneAt } }, 0, now);

    expect(cell('Left')).toHaveTextContent('~1 h 25 min');
    expect(cell('Left')).toHaveTextContent(/done about \d\d:\d\d/);
    unmount();
    figures();
    expect(screen.queryByText('Left')).not.toBeInTheDocument();
  });

  it('says Left takes longer than usual, with no end time, once the run is past its estimated end', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const doneAt = new Date(now - 10 * 60_000).toISOString();
    figures({ eta: { leftMs: 85 * 60_000, doneAt } }, 0, now);

    expect(cell('Left')).toHaveTextContent('takes longer than usual');
    expect(cell('Left')).not.toHaveTextContent('done about');
  });

  it('says in words an estimate that has no time', () => {
    figures({ eta: { leftMs: null, doneAt: null, why: 'person' } });

    expect(cell('Left')).toHaveTextContent('waits for you');
  });

  it('shows Returns with the count and the one section that sent the run back', () => {
    figures({
      returns: [
        { counter: 'review', count: 3, from: 'code-review', to: 'implement' },
        { counter: 'review-b', count: 1, from: 'code-review', to: 'implement' },
      ],
    });

    expect(cell('Returns')).toHaveTextContent('4');
    expect(cell('Returns')).toHaveTextContent('all from code review');
  });

  it('lists the sections when several sent it back, and says none without a return', () => {
    const { unmount } = figures({
      returns: [
        { counter: 'review', count: 2, from: 'code-review', to: 'implement' },
        { counter: 'checks', count: 1, from: 'checks', to: 'implement' },
      ],
    });
    expect(cell('Returns')).toHaveTextContent('3');
    expect(cell('Returns')).toHaveTextContent('code review, checks');
    unmount();
    figures();
    expect(cell('Returns')).toHaveTextContent('0none');
  });

  it('shows Started with when and by whom, and no owner without a takeover', () => {
    figures({ startedBy: 'inshop', launches: [{ phases: [], fromStep: null, createdAt: STARTED }] });

    expect(cell('Started')).toHaveTextContent(/by inshop/);
    expect(screen.queryByText(/Owned by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/main was red/)).not.toBeInTheDocument();
  });

  it('says who owns the run and since when only after a takeover, in the Started tooltip', async () => {
    const user = userEvent.setup({ delay: null });
    figures({ startedBy: 'octocat', ownerSince: '2026-11-12T10:30:00.000Z' });

    expect(cell('Started')).not.toHaveTextContent(/Owned by/);
    await user.hover(cell('Started'));
    expect(
      await screen.findByText(/^Owned by octocat since Nov 12, .+, before personal tokens it ran as machine$/),
    ).toBeInTheDocument();
  });

  it('names a run that a machine started as from before personal tokens, with no tooltip', async () => {
    const user = userEvent.setup({ delay: null });
    figures({ startedBy: 'machine' });

    expect(cell('Started')).toHaveTextContent('by machine (before personal tokens)');
    await user.hover(cell('Started'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(cell('Started')).not.toHaveAttribute('tabindex');
  });

  it('says main was red in one caption line, with what each main was at the start in the tooltip on hover and focus', async () => {
    const user = userEvent.setup({ delay: null });
    figures({
      startedBy: 'inshop',
      mainAtStart: [
        { repository: 'web', state: 'red' },
        { repository: 'api', state: 'green' },
      ],
    });

    expect(cell('Started')).toHaveTextContent('by inshop · main was red');
    expect(cell('Started')).not.toHaveTextContent('at the start');
    await user.hover(cell('Started'));
    expect(await screen.findByText('main of web was red at the start')).toBeInTheDocument();
    expect(screen.getByText('main of api was green at the start')).toBeInTheDocument();
    await user.unhover(cell('Started'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

    await user.tab();
    expect(cell('Started')).toHaveFocus();
    expect(await screen.findByText('main of web was red at the start')).toBeInTheDocument();
  });
});
