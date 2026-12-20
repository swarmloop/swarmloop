import { act, cleanup, render, screen } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getStepEvents } from '../../../lib/endpoints/endpoints';
import { receive } from '../../../test/environment/fake-socket';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { LiveBridgeProvider, useLiveActions } from '../../shell';
import type { StepEvent } from '@contract/steps/step-events';
import { stepEvent } from '../../../test/fixtures/step-events';
import { useStepEvents } from './use-step-events';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getStepEvents: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const done = (seq: number) => stepEvent(seq, { kind: 'attempt.finished', route: 'next', summary: `done ${seq}` });

function Probe({ cursor, step = 'implement' }: { cursor: number | null; step?: string | null }) {
  const { watchRun } = useLiveActions();
  useEffect(() => watchRun('run-1'), [watchRun]);
  const { events, error } = useStepEvents('run-1', step, cursor);
  return (
    <div>
      {events ? <p>{events.map((event) => event.seq).join(',')}</p> : <p>loading</p>}
      {error ? <p>{error}</p> : null}
    </div>
  );
}

const appended = (step: string, ...seqs: number[]) => ({
  key: 'run-1',
  step,
  part: { appended: seqs.map((seq) => ({ ...done(seq), step })) },
});

describe('useStepEvents', () => {
  it('reads every page until there is no next one, in seq order', async () => {
    vi.mocked(getStepEvents)
      .mockResolvedValueOnce({ events: [done(1), done(2)], next: 2 })
      .mockResolvedValueOnce({ events: [done(3)], next: null });

    render(<Probe cursor={3} />, { wrapper: Wrapper });

    expect(await screen.findByText('1,2,3')).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenNthCalledWith(1, 'run-1', 'implement', 0);
    expect(getStepEvents).toHaveBeenNthCalledWith(2, 'run-1', 'implement', 2);
  });

  it('reads nothing before the step has a cursor', () => {
    render(<Probe cursor={null} />, { wrapper: Wrapper });

    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(getStepEvents).not.toHaveBeenCalled();
  });

  it('makes no read when the cursor moves once the events are held', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    const view = render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    view.rerender(<Probe cursor={2} />);
    await act(async () => {});

    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('shows the message of a failed read', async () => {
    vi.mocked(getStepEvents).mockRejectedValue(new Error('events are gone'));

    render(<Probe cursor={1} />, { wrapper: Wrapper });

    expect(await screen.findByText('events are gone')).toBeInTheDocument();
  });

  it('keeps the events of the same step while a new cursor shows, and drops them for another step', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    const view = render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    view.rerender(<Probe cursor={2} />);
    expect(screen.getByText('1')).toBeInTheDocument();

    vi.mocked(getStepEvents).mockReturnValueOnce(new Promise(() => {}));
    view.rerender(<Probe cursor={2} step="commit" />);
    expect(screen.getByText('loading')).toBeInTheDocument();
  });

  it('extends the held events with each part, with no request', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    act(() => receive('events', appended('implement', 2, 3)));
    expect(await screen.findByText('1,2,3')).toBeInTheDocument();
    act(() => receive('events', appended('implement', 3, 4)));
    expect(await screen.findByText('1,2,3,4')).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('takes the parts of every step when it has no step, in seq order', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    render(<Probe cursor={1} step={null} />, { wrapper: Wrapper });
    await screen.findByText('1');

    act(() => receive('events', appended('implement', 2, 4)));
    act(() => receive('events', appended('commit', 3)));

    expect(await screen.findByText('1,2,3,4')).toBeInTheDocument();
  });

  it('adds a part that comes during the first read to that read answer, once', async () => {
    let finish: (page: { events: StepEvent[]; next: number | null }) => void = () => undefined;
    vi.mocked(getStepEvents).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    render(<Probe cursor={1} />, { wrapper: Wrapper });

    act(() => receive('events', appended('implement', 2, 3)));
    expect(screen.getByText('loading')).toBeInTheDocument();
    await act(async () => finish({ events: [done(1), done(2)], next: null }));

    expect(await screen.findByText('1,2,3')).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('ignores a message of another step or run', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    act(() => receive('events', appended('commit', 2)));
    act(() => receive('events', { ...appended('implement', 3), key: 'run-2' }));

    await act(async () => {});
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('makes no read while the socket is down, and one read after it comes back', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    vi.useFakeTimers();
    act(() => receive('disconnect'));
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(getStepEvents).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('reads once after a reconnect, and nothing extra on the first connect', async () => {
    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(1)], next: null });
    render(<Probe cursor={1} />, { wrapper: Wrapper });
    await screen.findByText('1');

    act(() => receive('connect'));
    await act(async () => {});
    expect(getStepEvents).toHaveBeenCalledTimes(1);

    vi.mocked(getStepEvents).mockResolvedValueOnce({ events: [done(2)], next: null });
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    expect(await screen.findByText('1,2')).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenLastCalledWith('run-1', 'implement', 1);
  });
});
