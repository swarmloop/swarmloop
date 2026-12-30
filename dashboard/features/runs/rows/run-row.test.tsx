import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { TAKES_LONGER, WAITS_FOR_YOU } from '@contract/views/eta';
import { READY_TO_MERGE, runSummary } from '../../../test/fixtures/fixtures';
import { STATE_RUNS } from '../run-list.spec-helpers';
import { RunRow } from './run-row';

const NOW = Date.parse('2026-11-12T12:00:00.000Z');
const MIN = 60_000;

function row(overrides: Partial<RunSummary> = {}, backlog: string | null = 'main') {
  const onOpen = vi.fn();
  const run = { ...runSummary(), ...overrides };
  render(<RunRow run={run} selected={false} now={NOW} backlog={backlog} onOpen={onOpen} onRemove={vi.fn()} />);
  return { onOpen, run };
}

const WORKING: Partial<RunSummary> = {
  title: 'Add the thing',
  currentStep: 'code-review',
  durationMs: 5 * MIN,
  usd: 1.5,
  eta: { leftMs: 25 * MIN, doneAt: new Date(NOW + 25 * MIN).toISOString() },
  backlog: { name: 'swarmloop', milestone: 3 },
  steps: { done: 4, running: 1, waiting: 3, blocked: 0 },
};

describe('RunRow of a working run', () => {
  it('shows the working dot, the time left at the right, and step · time · money', () => {
    row(WORKING);

    expect(screen.getByRole('img', { name: 'Working' }).querySelector('circle[fill="currentColor"]')).not.toBeNull();
    expect(screen.getByText('~25 min')).toBeInTheDocument();
    expect(screen.getByText('$1.50').parentElement).toHaveTextContent(/^code review · 5 min · \$1\.50/);
  });

  it('writes the cost in the money colour and the time left in the mono face', () => {
    row(WORKING);

    expect(screen.getByText('$1.50')).toHaveStyle({ color: 'rgb(156, 39, 176)', fontFamily: 'var(--font-mono)' });
    expect(screen.getByText('~25 min')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });

  it('shows a long title whole and clamps it to two lines by style', () => {
    const title = `Record the legacy API: ${'authentication, users, groups, roles, '.repeat(8)}end`;
    row({ ...WORKING, title });

    expect(screen.getByText(title)).toHaveStyle({ fontWeight: '500', overflow: 'hidden' });
    expect(screen.getByText(title)).toHaveStyle('-webkit-line-clamp: 2');
  });

  it('counts the estimate down in hours and minutes as the clock moves', () => {
    row({ ...WORKING, eta: { leftMs: 150 * MIN, doneAt: new Date(NOW + 150 * MIN).toISOString() } });

    expect(screen.getByText('~2 h 30 min')).toBeInTheDocument();
  });

  it('says it takes longer than usual in place of a time when it has run longer than every earlier run', () => {
    row({ ...WORKING, eta: TAKES_LONGER });

    expect(screen.getByText('takes longer than usual')).toBeInTheDocument();
    expect(screen.queryByText(/^~/)).not.toBeInTheDocument();
  });

  it('says it takes longer than usual in place of a time once the run is past its estimated end', () => {
    row({ ...WORKING, eta: { leftMs: 25 * MIN, doneAt: new Date(NOW - 5 * MIN).toISOString() } });

    expect(screen.getByText('takes longer than usual')).toBeInTheDocument();
    expect(screen.queryByText(/^~/)).not.toBeInTheDocument();
  });

  it('links to the run at its own address, names no backlog, and draws a thin step bar', () => {
    row(WORKING);

    expect(screen.getByRole('link')).toHaveAttribute('href', `/runs/${runSummary().key}`);
    expect(screen.queryByText(/swarmloop · M3/)).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('img', { name: '4 steps done: done 4, running 1, waiting 3, blocked 0' })).getByTestId(
        'segments-track',
      ),
    ).toHaveStyle({ height: '3px' });
  });

  it("names the run's own backlog and milestone as a link when the list is of every backlog", () => {
    row(WORKING, null);

    expect(screen.getByRole('link', { name: 'Open backlog swarmloop' })).toHaveAttribute('href', '/backlogs/swarmloop');
    expect(screen.getByText('swarmloop · M3')).toBeInTheDocument();
  });

  it('opens the backlog from its label and the run from the row, as two links side by side', async () => {
    const user = userEvent.setup({ delay: null });
    const { onOpen, run } = row(WORKING, null);
    const label = screen.getByRole('link', { name: 'Open backlog swarmloop' });
    const title = screen.getByText('Add the thing');

    expect(label).toHaveAttribute('href', '/backlogs/swarmloop');
    expect(label.parentElement?.closest('a')).toBeNull();
    expect(title).toHaveAttribute('href', `/runs/${run.key}`);
    expect(title.querySelector('a')).toBeNull();

    await user.click(label);
    expect(onOpen).not.toHaveBeenCalled();

    await user.click(title);
    expect(onOpen).toHaveBeenCalledWith(run.key);
  });

  it('shows no bar when the run has no step figures', () => {
    row({ ...WORKING, steps: undefined });

    expect(screen.queryByRole('img', { name: /steps done/ })).not.toBeInTheDocument();
  });

  it('says when it started and last changed in a tooltip on the title', async () => {
    const user = userEvent.setup({ delay: null });
    row(WORKING);

    await user.hover(screen.getByText('Add the thing'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Started .* · Last change /);
  });

  it('opens the run by its key when clicked', async () => {
    const user = userEvent.setup({ delay: null });
    const { onOpen, run } = row(WORKING);

    await user.click(screen.getByText('Add the thing'));

    expect(onOpen).toHaveBeenCalledWith(run.key);
  });
});

describe('RunRow of a run that needs you', () => {
  it('shows a failed run with its red icon and the state in words', () => {
    row({
      state: 'failed',
      status: 'failed',
      stateReason: { code: ERROR_CODES.STEP_FAILED, message: 'The step failed' },
    });

    expect(screen.queryByRole('img', { name: 'Working' })).not.toBeInTheDocument();
    expect(screen.getByText('Failed')).toHaveStyle({ color: 'rgb(211, 47, 47)' });
    expect(screen.getByLabelText(/^Failed/)).toBeInTheDocument();
  });

  it('shows a run waiting for an answer with its own words and no step or money', () => {
    row({
      state: 'waiting',
      status: 'waiting',
      stateReason: { code: 'NEEDS_ANSWERS', message: 'Questions are open' },
    });

    expect(screen.getByText('Waiting for you')).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });
});

describe('RunRow estimate of a run that needs you', () => {
  it('has its word on its line and no estimate at the right', () => {
    row({
      state: 'waiting',
      status: 'waiting',
      stateReason: { code: 'NEEDS_ANSWERS', message: 'Questions are open' },
      eta: WAITS_FOR_YOU,
    });

    expect(screen.getByText('Waiting for you')).toBeInTheDocument();
    expect(screen.queryByText(/waits for you/)).not.toBeInTheDocument();
  });
});

describe('RunRow of a top-level merge wait', () => {
  const MERGE_WAIT: Partial<RunSummary> = {
    title: 'Export the legacy settings',
    status: 'done',
    currentStep: 'done',
    state: 'waiting',
    stateReason: READY_TO_MERGE,
    durationMs: 160 * MIN,
    usd: 9.4,
    eta: undefined,
    backlog: { name: 'swarmloop', milestone: 1 },
  };

  it('reads Ready to merge where a working row shows its step, with its spent time and money and no time left', () => {
    row(MERGE_WAIT);

    expect(screen.getByText('$9.40').parentElement).toHaveTextContent(/^Ready to merge · 2 h 40 min · \$9\.40/);
    expect(screen.queryByText(/^~/)).not.toBeInTheDocument();
  });
});

describe('RunRow state words', () => {
  it.each(STATE_RUNS)(
    'names the state $word on its icon, never with a commit or login in the text',
    ({ word, run }) => {
      row(run);

      expect(screen.getByRole('img', { name: new RegExp(`^${word}`) })).toBeInTheDocument();
      expect(screen.queryByText(/abcdef|by ada|by grace/, { ignore: 'script, style, title' })).not.toBeInTheDocument();
    },
  );

  it('labels a green subtask Queued to merge into the epic with its wait reason, never Ready to merge', () => {
    row({
      status: 'done',
      currentStep: 'done',
      state: 'waiting',
      stateReason: READY_TO_MERGE,
      parentKey: 'run-0',
      taskId: 'a',
      mergeWait: 'waiting for b, which is blocked',
    });

    expect(screen.getByRole('img', { name: /^Queued to merge into the epic/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Queued to merge into the epic: .*waiting for b/ })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Ready to merge/ })).not.toBeInTheDocument();
  });

  it('labels a merged subtask Merged', () => {
    row({
      status: 'done',
      state: 'done',
      outcome: 'merged',
      parentKey: 'run-0',
      merge: { merged: { 'acme/demo': { sha: 'abcdef123', by: null, at: '2026-05-01T10:00:00.000Z', url: null } } },
    });

    expect(screen.getByRole('img', { name: /^Merged/ })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Queued to merge/ })).not.toBeInTheDocument();
  });
});
