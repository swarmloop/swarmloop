import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTheme } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { REASON } from '@contract/reasons/reason-words';
import { mediaWidth } from '../../../test/environment/viewport';
import { passFailure } from '../../../test/fixtures/pass-failure';
import { LiveBridgeProvider } from '../../shell';
import { listRun } from '../run-list.spec-helpers';
import { RunsTable } from './runs-table';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/endpoints', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listRuns: vi.fn(),
}));

/** Local noon on 12 Nov 2026, as the list spec helpers use. */
const NOW = new Date(2026, 10, 12, 12).getTime();
const TODAY = new Date(2026, 10, 12, 9).toISOString();
const MAY = new Date(2026, 4, 3, 10).toISOString();

const merged = listRun({
  key: 'r-merged',
  title: 'Merged run',
  status: 'done',
  state: 'done',
  outcome: 'merged',
  updatedAt: TODAY,
  endedAt: MAY,
  durationMs: 90_000,
  usd: 1.5,
  backlog: { name: 'shop', milestone: 2 },
});
const working = listRun({ key: 'r-working', title: 'Working run', currentStep: 'code-review', updatedAt: TODAY });
const failed = listRun({
  key: 'r-failed',
  title: 'Failed run',
  status: 'failed',
  state: 'failed',
  stateReason: { code: ERROR_CODES.STEP_FAILED, message: 'The step failed' },
  endedAt: TODAY,
});
const planned = listRun({
  key: 'r-planned',
  title: 'Planned run',
  status: 'waiting',
  state: 'waiting',
  stateReason: { code: REASON.notStarted, message: 'Not started' },
});
const epic = listRun({
  key: 'e-1',
  title: 'Epic run',
  epic: { usd: 14.88, durationMs: 126 * 60_000 },
  taskCounts: { merged: 1, running: 1 },
});
const task = (key: string, title: string): RunSummary => listRun({ key, title, parentKey: 'e-1' });

function table(runs: RunSummary[], onOpen = vi.fn(), onRemove = vi.fn()) {
  const { container } = render(<RunsTable runs={runs} now={NOW} onOpen={onOpen} onRemove={onRemove} />, {
    wrapper: LiveBridgeProvider,
  });
  return { onOpen, onRemove, container };
}

const row = (title: string) => screen.getByText(title).closest('[data-nav]') as HTMLElement;

describe('RunsTable', () => {
  it('groups the runs under the day each ended, newest first, falling back to the last change', () => {
    table([merged, working, failed]);

    const days = screen.getAllByRole('region').map((day) => day.getAttribute('aria-label'));
    expect(days).toEqual(['Today', 'May 3']);
    expect(within(screen.getByRole('region', { name: 'May 3' })).getByText('Merged run')).toBeInTheDocument();
    const today = within(screen.getByRole('region', { name: 'Today' }));
    expect(today.getByText('Working run')).toBeInTheDocument();
    expect(today.getByText('Failed run')).toBeInTheDocument();
  });

  it('sets a long title in one regular line cut with an ellipsis', () => {
    table([listRun({ key: 'r-long', title: `A long title ${'that goes on '.repeat(20)}`.trim() })]);

    const title = getComputedStyle(screen.getByRole('link', { name: /^A long title/ }));
    expect(title.whiteSpace).toBe('nowrap');
    expect(title.textOverflow).toBe('ellipsis');
    expect(title.fontWeight).not.toBe('600');
  });

  it("shows a run's key, backlog and milestone, outcome, time, cost and end", () => {
    table([merged]);

    const cells = within(row('Merged run'));
    expect(cells.getByText('r-merged')).toBeInTheDocument();
    expect(cells.getByRole('link', { name: 'Open backlog shop' })).toHaveTextContent('shop · M2');
    expect(cells.getByText('merged')).toBeInTheDocument();
    expect(cells.getByText('1 min')).toBeInTheDocument();
    expect(cells.getByText('$1.50')).toBeInTheDocument();
    expect(cells.getByText(/^\d\d:\d\d$/)).toBeInTheDocument();
  });

  it('opens each day with the names of the columns, and its label follows them', () => {
    table([merged, working]);

    for (const name of ['Today', 'May 3']) {
      const day = screen.getByRole('region', { name });
      const [label, names] = [day.querySelector('h2'), within(day).getByTestId('column-names')];
      expect(label).toHaveTextContent(name);
      expect(names.compareDocumentPosition(label as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(names).toHaveTextContent('RunBacklogOutcomeTimeCostEnded');
    }
  });

  it('colours merged green, failed red and any other outcome quiet, and the cost in the money colour', () => {
    const { palette } = createTheme();
    table([merged, failed, working]);

    expect(within(row('Merged run')).getByText('merged')).toHaveStyle({ color: palette.success.main });
    expect(within(row('Failed run')).getByText('failed')).toHaveStyle({ color: palette.error.main });
    expect(within(row('Working run')).getByText('code review')).toHaveStyle({ color: palette.text.secondary });
    expect(within(row('Merged run')).getByText('$1.50')).toHaveStyle({ color: palette.secondary.main });
  });

  it('says under the title that the last pass of a waiting run failed, and says nothing otherwise', () => {
    const failing = listRun({
      key: 'r-pass',
      title: 'Passing run',
      lastPassFailure: passFailure(),
    });
    table([failing, merged]);

    expect(within(row('Passing run')).getByText(/Last pass failed since/)).toHaveTextContent('implement failed: boom');
    expect(within(row('Merged run')).queryByText(/Last pass failed/)).not.toBeInTheDocument();
  });

  it('says failed for a failed run, the step for an active run and the state word for a planned run', () => {
    table([working, failed, planned]);

    expect(within(row('Working run')).getByText('code review')).toBeInTheDocument();
    expect(within(row('Failed run')).getByText('failed')).toBeInTheDocument();
    const words = within(row('Planned run')).getAllByText('Waiting to start');
    expect(words.filter((word) => word.tagName === 'DIV')).toHaveLength(1);
  });

  it("opens an epic to its subtasks, which show the epic's own totals and pick like a run", async () => {
    const { onOpen } = table([epic, task('e-1-a', 'First task'), task('e-1-b', 'Second task')]);
    expect(within(row('Epic run')).getByText('$14.88')).toBeInTheDocument();
    expect(screen.queryByText('First task')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Expand subtasks of Epic run' }));

    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByText('First task')).toBeInTheDocument();
    expect(screen.getByText('Second task')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Second task'));
    expect(onOpen).toHaveBeenCalledWith('e-1-b');
  });

  it('asks to remove a run from its row without opening it', async () => {
    const { onOpen, onRemove } = table([merged]);

    await userEvent.hover(row('Merged run'));
    await userEvent.click(within(row('Merged run')).getByRole('button', { name: 'Remove Merged run' }));

    expect(onRemove).toHaveBeenCalledWith(merged);
    expect(onOpen).not.toHaveBeenCalled();
  });

  describe('picking', () => {
    it('opens the key on a plain click on the row or on its title, and the title keeps its link', async () => {
      const { onOpen } = table([merged, working]);
      expect(screen.getByRole('link', { name: 'Merged run' })).toHaveAttribute('href', '/runs/r-merged');

      await userEvent.click(within(row('Working run')).getByText('code review'));
      expect(onOpen).toHaveBeenLastCalledWith('r-working');

      const click = fireEvent.click(screen.getByRole('link', { name: 'Merged run' }));
      expect(onOpen).toHaveBeenLastCalledWith('r-merged');
      expect(onOpen).toHaveBeenCalledTimes(2);
      expect(click).toBe(false);
    });

    it('leaves a modified click to the browser: it opens no run and does not cancel the link', () => {
      const { onOpen, container } = table([merged]);

      let cancelled = true;
      const watch = (event: Event): void => {
        cancelled = event.defaultPrevented;
        event.preventDefault();
      };
      container.addEventListener('click', watch);
      fireEvent.click(screen.getByRole('link', { name: 'Merged run' }), { ctrlKey: true });
      container.removeEventListener('click', watch);

      expect(cancelled).toBe(false);
      expect(onOpen).not.toHaveBeenCalled();
    });
  });
});

describe('RunsTable on a phone', () => {
  mediaWidth(600);

  it("shows the run list's rows with no column names, and a plain click picks the key", async () => {
    const { onOpen } = table([working, epic, task('e-1-a', 'First task')]);

    expect(screen.queryByText('Outcome')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('Working run'));
    expect(onOpen).toHaveBeenLastCalledWith('r-working');
    await userEvent.click(screen.getByText('Epic run'));
    expect(onOpen).toHaveBeenLastCalledWith('e-1');
    expect(screen.getByRole('button', { name: 'Expand subtasks of Epic run' })).toBeInTheDocument();
  });

  it("names each run's backlog and milestone as a link to that backlog, as the desktop Backlog column does", () => {
    table([merged]);

    expect(screen.getByRole('link', { name: 'Open backlog shop' })).toHaveAttribute('href', '/backlogs/shop');
    expect(screen.getByText('shop · M2')).toBeInTheDocument();
  });
});
