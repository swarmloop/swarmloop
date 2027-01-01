import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewScope } from '@contract/api';
import { getSession } from '../../lib/endpoints/endpoints';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { StarStrip } from './star-strip';

vi.mock('../../lib/endpoints/endpoints', () => ({ getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-01-07T13:00:00.000Z');
const SOURCE = 'https://source.example/swarmloop';
const MERGED = '2026-01-07T12:00:00.000Z';
const NEWER_MERGE = '2026-01-07T13:30:00.000Z';
const KEY = 'swarmloop.overview.star';

function scopeWithMerge(lastMergeAt: string | null): OverviewScope {
  return { ...overviewScopes()[1], lastMergeAt };
}

function strip(shown: OverviewScope | null) {
  return (
    <LiveBridgeProvider>
      <StarStrip scope={shown} />
    </LiveBridgeProvider>
  );
}

function renderStrip(shown: OverviewScope | null) {
  return render(strip(shown), { wrapper: QueryWrapper });
}

/** Lets the session's answer reach the page: the query client hands it on in a timer of no delay. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

const shownStrip = () => screen.queryByRole('region', { name: 'Star on GitHub' });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  window.localStorage.clear();
  vi.mocked(getSession).mockResolvedValue({ user: 'ada', sourceUrl: SOURCE });
});

afterEach(() => vi.useRealTimers());

describe('StarStrip', () => {
  it('stays hidden without a source address', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'ada', sourceUrl: null });
    renderStrip(scopeWithMerge(MERGED));
    await settle();
    expect(getSession).toHaveBeenCalled();
    expect(shownStrip()).toBeNull();
  });

  it('stays hidden without a merge of the shown backlog', async () => {
    renderStrip(scopeWithMerge(null));
    await settle();
    expect(getSession).toHaveBeenCalled();
    expect(shownStrip()).toBeNull();
  });

  it('shows after a merge, links the source address, and Not now hides it until the day ends', async () => {
    const { rerender } = renderStrip(scopeWithMerge(MERGED));
    await settle();
    const section = screen.getByRole('region', { name: 'Star on GitHub' });
    const link = within(section).getByRole('link', { name: 'Star on GitHub' });
    expect(link).toHaveAttribute('href', SOURCE);
    expect(link.matches('[target="_blank"]')).toBe(true);
    expect(link).toHaveAttribute('rel', 'noreferrer');

    fireEvent.click(within(section).getByRole('button', { name: 'Not now' }));
    expect(shownStrip()).toBeNull();

    rerender(strip(scopeWithMerge(NEWER_MERGE)));
    expect(shownStrip()).toBeNull();

    vi.setSystemTime(NOW + DAY_MS);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(shownStrip()).toBeInTheDocument();
  });

  it('records the link as followed after the click, and a new mount shows nothing', async () => {
    const first = renderStrip(scopeWithMerge(MERGED));
    await settle();
    const link = screen.getByRole('link', { name: 'Star on GitHub' });
    // jsdom does not open a tab: the default action of the click is stopped here, the answer is what this test checks.
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    await settle();
    expect(shownStrip()).toBeNull();

    first.unmount();
    vi.setSystemTime(NOW + 2 * DAY_MS);
    renderStrip(scopeWithMerge(NEWER_MERGE));
    await settle();
    expect(shownStrip()).toBeNull();
  });

  it('records the link as followed on a middle click too', async () => {
    renderStrip(scopeWithMerge(MERGED));
    await settle();
    const middleClick = new MouseEvent('auxclick', { bubbles: true, button: 1 });
    fireEvent(screen.getByRole('link', { name: 'Star on GitHub' }), middleClick);
    await settle();
    expect(shownStrip()).toBeNull();
  });

  it('ends after the seventh close, also after a new mount', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ closes: 6, at: NOW - DAY_MS }));
    const first = renderStrip(scopeWithMerge(MERGED));
    await settle();
    expect(shownStrip()).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    first.unmount();
    vi.setSystemTime(NOW + 2 * DAY_MS);
    renderStrip(scopeWithMerge(NEWER_MERGE));
    await settle();
    expect(shownStrip()).toBeNull();
  });
});
