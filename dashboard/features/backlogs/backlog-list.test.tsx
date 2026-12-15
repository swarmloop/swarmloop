import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listBacklogs } from '../../lib/endpoints/backlog-endpoints';
import { backlogView, summaryOf } from '../../test/fixtures/backlog-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { BacklogList } from './backlog-list';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn(), createBacklog: vi.fn() }));
vi.mock('../../lib/endpoints/endpoints', () => ({
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  refreshRemote: vi.fn(),
  getCommand: vi.fn(),
  createRepository: vi.fn(),
}));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());
vi.mock('../shell', async () => {
  const bridge = await import('../shell/use-live-bridge');
  const { useOnReconnect } = await import('../shell/live/use-on-reconnect');
  const { useCommandOutcome } = await import('../shell/live/use-command-outcome');
  return {
    LiveBridgeProvider: bridge.LiveBridgeProvider,
    useLiveBridge: bridge.useLiveBridge,
    useBacklogEvents: bridge.useBacklogEvents,
    useCommandEnds: bridge.useCommandEnds,
    useOnReconnect,
    useCommandOutcome,
  };
});

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(listBacklogs).mockResolvedValue(
    [backlogView(), backlogView({ name: 'shop', milestones: [] })].map(summaryOf),
  );
});

describe('BacklogList', () => {
  it('shows each backlog with its progress, marks the selected one and ends with + New backlog', async () => {
    render(<BacklogList selected="swarmloop" />, { wrapper: Wrapper });

    const first = await screen.findByRole('link', { name: /swarmloop/ });
    expect(first).toHaveTextContent('M3 · 0/1');
    expect(first).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'shop' })).not.toHaveAttribute('aria-current');
    const last = screen.getAllByRole('button').at(-1);
    expect(last).toHaveTextContent('+ New backlog');
  });

  it('goes to a backlog on click and tells the shell', async () => {
    const picked = vi.fn();
    render(<BacklogList selected="swarmloop" onPick={picked} />, { wrapper: Wrapper });

    const link = await screen.findByRole('link', { name: 'shop' });
    expect(link).toHaveAttribute('href', '/backlogs/shop');
    await userEvent.click(link);
    expect(picked).toHaveBeenCalled();
  });

  it('reads the backlogs again after a reconnect, and nothing extra on the first connect', async () => {
    render(<BacklogList selected="swarmloop" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'shop' });

    act(() => receive('connect'));
    await act(async () => {});
    expect(listBacklogs).toHaveBeenCalledTimes(1);

    vi.mocked(listBacklogs).mockResolvedValue([summaryOf(backlogView({ name: 'blog', milestones: [] }))]);
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    expect(await screen.findByRole('link', { name: 'blog' })).toBeInTheDocument();
    expect(listBacklogs).toHaveBeenCalledTimes(2);
  });

  it('shows the summary an event carries and reads no list again', async () => {
    render(<BacklogList selected="swarmloop" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: /swarmloop/ });
    const summary = summaryOf(backlogView());

    const changed = { ...summary, active: { ...summary.active!, settled: 1 } };

    act(() =>
      receive('backlog', {
        backlog: 'swarmloop',
        summaries: { changed: [changed], removed: [], order: ['swarmloop', 'shop'] },
      }),
    );

    expect(await screen.findByRole('link', { name: /swarmloop/ })).toHaveTextContent('M3 · 1/1');
    expect(listBacklogs).toHaveBeenCalledTimes(1);
  });
});
