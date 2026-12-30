import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import type { PartCounts } from '@contract/views/run-list';
import { localTime } from '../../../lib/format/format';
import { LiveBridgeProvider } from '../../shell';
import { listRun } from '../run-list.spec-helpers';
import { RunsListProvider } from '../list-context';
import { RunsScreen } from './runs-screen';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/endpoints', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listRuns: vi.fn(),
}));

const NOW = new Date(2026, 10, 12, 12).getTime();
const COUNTS: PartCounts = { active: 4, 'needs-you': 2, working: 2, planned: 7, done: 463, all: 467 };
const done = listRun({
  key: 'r-1',
  title: 'First done run',
  status: 'done',
  state: 'done',
  outcome: 'merged',
  endedAt: new Date(2026, 10, 12, 10).toISOString(),
});

type Value = ComponentProps<typeof RunsListProvider>['value'];

const showList = vi.fn();
const openRun = vi.fn();
const askRemove = vi.fn();

function screenWith(overrides: Partial<Record<keyof Value, unknown>> = {}) {
  const value = {
    runs: [done] as RunSummary[],
    counts: COUNTS,
    otherMatches: 0,
    next: 'older-1',
    previous: null,
    listing: false,
    loaded: true,
    now: NOW,
    error: null,
    retry: vi.fn(),
    showList,
    openRun,
    askRemove,
    ...overrides,
  } as unknown as Value;
  return render(
    <RunsListProvider value={value}>
      <RunsScreen backlogs={['shop', 'swarmloop']} />
    </RunsListProvider>,
    { wrapper: LiveBridgeProvider },
  );
}

beforeEach(() => {
  showList.mockClear();
  openRun.mockClear();
  window.history.pushState(null, '', '/runs');
});

/** The paragraph of the pager that says the count in words. */
function countLine(text: string): HTMLElement {
  return screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === text);
}

describe('RunsScreen', () => {
  it('shows the title, the five parts with the server counts and the selected part filled', () => {
    window.history.pushState(null, '', '/runs?show=done');
    screenWith();

    expect(screen.getByRole('heading', { level: 1, name: 'Runs' })).toBeInTheDocument();
    const pills = within(screen.getByRole('group', { name: 'Part' })).getAllByRole('button');
    expect(pills.map((pill) => pill.textContent)).toEqual([
      'Active 4',
      'Needs you 2',
      'Planned 7',
      'Done 463',
      'All 467',
    ]);
    expect(pills.map((pill) => pill.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'false',
      'true',
      'false',
    ]);
  });

  it('asks the query of every word, pages Older and Newer by from, and shows the count of the part', async () => {
    window.history.pushState(
      null,
      '',
      '/runs?show=done&filter=login&backlog=shop&outcome=merged&ended=2026-03-01..2026-03-31',
    );
    const { unmount } = screenWith();

    expect(showList).toHaveBeenLastCalledWith(
      'done',
      'login',
      {
        backlog: 'shop',
        outcome: 'merged',
        ended: { from: new Date(2026, 2, 1).toISOString(), to: new Date(2026, 2, 31, 23, 59, 59, 999).toISOString() },
      },
      undefined,
    );
    expect(countLine('463 done, newest first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Newer' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Older' }));

    expect(window.location.search).toContain('from=older-1');
    expect(showList.mock.lastCall?.[3]).toBe('older-1');
    expect(showList.mock.lastCall?.[0]).toBe('done');

    unmount();
    window.history.pushState(null, '', '/runs?show=done&from=older-1');
    screenWith({ next: null, previous: 'newer-1' });
    await userEvent.click(screen.getByRole('button', { name: 'Newer' }));
    expect(window.location.search).toBe('?show=done&from=newer-1');
    expect(screen.getByRole('button', { name: 'Older' })).toBeDisabled();
  });

  it('shows an active merge wait as Ready to merge with no end time, and a merged run with its end', () => {
    const waiting = listRun({
      key: 'r-2',
      title: 'Waiting run',
      status: 'done',
      state: 'waiting',
      stateReason: { code: 'READY_TO_MERGE', message: 'Ready to merge', on: 'merge' },
      outcome: null,
      endedAt: new Date(2026, 10, 12, 11).toISOString(),
    });
    screenWith({ runs: [waiting, done] });

    const waitingRow = screen.getByText('Waiting run').closest('li') as HTMLElement;
    expect(within(waitingRow).getByText('Ready to merge', { selector: 'div' })).toBeInTheDocument();
    expect(within(waitingRow).queryByText('done')).not.toBeInTheDocument();
    expect(within(waitingRow).queryByText(localTime(waiting.endedAt as string))).not.toBeInTheDocument();
    const mergedRow = screen.getByText('First done run').closest('li') as HTMLElement;
    expect(within(mergedRow).getByText(localTime(done.endedAt as string))).toBeInTheDocument();
  });

  it('puts the count line and Newer and Older after the table region, outside it', () => {
    window.history.pushState(null, '', '/runs?show=done');
    screenWith();

    const table = screen.getByRole('region', { name: 'Runs table' });
    for (const pager of [countLine('463 done, newest first'), screen.getByRole('button', { name: 'Older' })]) {
      expect(table).not.toContainElement(pager);
      expect(table.compareDocumentPosition(pager) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('drops from when the part changes', async () => {
    window.history.pushState(null, '', '/runs?show=done&from=older-1');
    screenWith();

    await userEvent.click(screen.getByRole('button', { name: 'Needs you 2' }));

    expect(window.location.search).toBe('?show=needs-you');
  });

  it('opens a run through the shell openRun', async () => {
    screenWith();

    await userEvent.click(screen.getByText('First done run'));

    expect(openRun).toHaveBeenCalledWith('r-1');
  });

  it('says what is empty and offers the other part when a search finds runs there', async () => {
    window.history.pushState(null, '', '/runs?show=active&filter=login');
    screenWith({ runs: [], otherMatches: 3, next: null });

    expect(screen.getByText('No active runs match.')).toBeInTheDocument();
    await act(() => userEvent.click(screen.getByRole('button', { name: 'Show 3 matching runs done' })));

    expect(window.location.search).toBe('?show=done&filter=login');
  });

  it('offers to clear the search and filters when nothing matches and no other part does', async () => {
    window.history.pushState(null, '', '/runs?show=done&filter=zzz&outcome=failed');
    screenWith({ runs: [], next: null });

    await userEvent.click(screen.getByRole('button', { name: 'Clear the search and filters' }));

    expect(window.location.search).toBe('?show=done');
  });

  it('says the error with a retry', () => {
    const retry = vi.fn();
    screenWith({ error: 'The server is down', retry });

    expect(screen.getByRole('alert')).toHaveTextContent('The server is down');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
