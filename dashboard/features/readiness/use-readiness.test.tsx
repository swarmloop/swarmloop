import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadinessItem } from '@contract/views/readiness';
import { getReadiness } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { ReadinessProvider, useReadiness } from './use-readiness';

vi.mock('../../lib/endpoints/endpoints', () => ({ getReadiness: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const item = (id: ReadinessItem['id'], status: ReadinessItem['status']): ReadinessItem => ({
  id,
  status,
  line: `${id} line`,
  short: `${id} short`,
  action: `${id} action`,
});

function Probe() {
  const { items, blocker, error, loading, refreshFailed, checkedAt } = useReadiness();
  return (
    <div>
      <p>items: {items.length}</p>
      <p>blocker: {blocker?.id ?? 'none'}</p>
      <p>loading: {String(loading)}</p>
      <p>refreshFailed: {String(refreshFailed)}</p>
      <p>checkedAt: {checkedAt ?? 'none'}</p>
      {error ? <p>error: {error}</p> : null}
    </div>
  );
}

function renderProbe(): void {
  render(
    <LiveBridgeProvider>
      <ReadinessProvider>
        <Probe />
      </ReadinessProvider>
    </LiveBridgeProvider>,
    { wrapper: QueryWrapper },
  );
}

const CHECKED_AT = '2026-01-01T00:00:00.000Z';

describe('useReadiness', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('blocks on the first fail item', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [item('docker', 'ok'), item('disk', 'fail'), item('paths', 'fail')],
      checkedAt: CHECKED_AT,
    });
    renderProbe();
    expect(await screen.findByText('blocker: disk')).toBeInTheDocument();
    expect(screen.getByText('items: 3')).toBeInTheDocument();
  });

  it('does not block on warn items', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [item('images', 'warn'), item('docker', 'ok')],
      checkedAt: CHECKED_AT,
    });
    renderProbe();
    expect(await screen.findByText('items: 2')).toBeInTheDocument();
    expect(screen.getByText('blocker: none')).toBeInTheDocument();
  });

  it('does not block when the report cannot be read, and gives the error text', async () => {
    vi.mocked(getReadiness).mockRejectedValue(new Error('boom'));
    renderProbe();
    expect(await screen.findByText('error: boom')).toBeInTheDocument();
    expect(screen.getByText('blocker: none')).toBeInTheDocument();
  });

  it('reads once on mount and asks for no request in the next minutes', async () => {
    vi.useFakeTimers();
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('disk', 'fail')], checkedAt: CHECKED_AT });
    renderProbe();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('items: 1')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(getReadiness).toHaveBeenCalledTimes(1);
  });

  it('applies the parts of the report that the socket sends', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('disk', 'ok')], checkedAt: CHECKED_AT });
    renderProbe();
    expect(await screen.findByText('blocker: none')).toBeInTheDocument();

    const later = '2026-01-01T00:01:00.000Z';
    act(() =>
      receive('readiness', {
        part: {
          items: { changed: [item('disk', 'fail'), item('docker', 'ok')], removed: [], order: ['disk', 'docker'] },
          checkedAt: later,
        },
      }),
    );
    expect(await screen.findByText('blocker: disk')).toBeInTheDocument();
    expect(screen.getByText('items: 2')).toBeInTheDocument();
    expect(screen.getByText(`checkedAt: ${later}`)).toBeInTheDocument();
    expect(getReadiness).toHaveBeenCalledTimes(1);
  });

  it('shows the built report when a part fills the empty first one', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
    renderProbe();
    expect(await screen.findByText('loading: true')).toBeInTheDocument();

    act(() =>
      receive('readiness', {
        part: { items: { changed: [item('docker', 'fail')], removed: [], order: ['docker'] }, checkedAt: CHECKED_AT },
      }),
    );
    expect(await screen.findByText('items: 1')).toBeInTheDocument();
    expect(screen.getByText('loading: false')).toBeInTheDocument();
    expect(getReadiness).toHaveBeenCalledTimes(1);
  });

  it('shows the built report when the whole one fills the empty first one', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
    renderProbe();
    expect(await screen.findByText('loading: true')).toBeInTheDocument();

    act(() => receive('readiness', { part: { items: { items: [item('docker', 'fail')] }, checkedAt: CHECKED_AT } }));

    expect(await screen.findByText('items: 1')).toBeInTheDocument();
    expect(screen.getByText('loading: false')).toBeInTheDocument();
  });

  it('replaces one item by its id and keeps the others', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({
      items: [item('docker', 'ok'), item('disk', 'ok')],
      checkedAt: CHECKED_AT,
    });
    renderProbe();
    expect(await screen.findByText('items: 2')).toBeInTheDocument();

    act(() =>
      receive('readiness', {
        part: {
          items: { changed: [item('disk', 'fail')], removed: [], order: ['docker', 'disk'] },
          checkedAt: CHECKED_AT,
        },
      }),
    );

    expect(await screen.findByText('blocker: disk')).toBeInTheDocument();
    expect(screen.getByText('items: 2')).toBeInTheDocument();
  });

  it('moves checkedAt on a part that has the time alone, and the items stay', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('disk', 'fail')], checkedAt: CHECKED_AT });
    renderProbe();
    expect(await screen.findByText('blocker: disk')).toBeInTheDocument();

    const later = '2026-01-01T00:01:00.000Z';
    act(() => receive('readiness', { part: { checkedAt: later } }));

    expect(await screen.findByText(`checkedAt: ${later}`)).toBeInTheDocument();
    expect(screen.getByText('blocker: disk')).toBeInTheDocument();
    expect(screen.getByText('items: 1')).toBeInTheDocument();
  });

  it('reads again after a reconnect, and keeps the last report when that read fails', async () => {
    vi.mocked(getReadiness).mockReset();
    vi.mocked(getReadiness).mockResolvedValueOnce({ items: [item('disk', 'fail')], checkedAt: CHECKED_AT });
    renderProbe();
    expect(await screen.findByText('blocker: disk')).toBeInTheDocument();
    act(() => receive('connect'));
    expect(getReadiness).toHaveBeenCalledTimes(1);

    vi.mocked(getReadiness).mockRejectedValue(new Error('boom'));
    act(() => receive('disconnect'));
    act(() => receive('connect'));
    expect(await screen.findByText('refreshFailed: true')).toBeInTheDocument();
    expect(getReadiness).toHaveBeenCalledTimes(2);
    expect(screen.getByText('blocker: disk')).toBeInTheDocument();
    expect(screen.getByText(`checkedAt: ${CHECKED_AT}`)).toBeInTheDocument();
    expect(screen.queryByText('error: boom')).not.toBeInTheDocument();
  });

  it('counts an empty report without a time as loading, and one with items as a report', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
    renderProbe();
    expect(await screen.findByText('items: 0')).toBeInTheDocument();
    expect(screen.getByText('loading: true')).toBeInTheDocument();
  });

  it('is not loading for a report with items and no time', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('docker', 'ok')], checkedAt: null });
    renderProbe();
    expect(await screen.findByText('items: 1')).toBeInTheDocument();
    expect(screen.getByText('loading: false')).toBeInTheDocument();
  });
});
