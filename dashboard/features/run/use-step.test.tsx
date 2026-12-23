import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { getRunLogPage, getStep } from '../../lib/endpoints/endpoints';
import { emitted, receive } from '../../test/environment/fake-socket';
import { stepView, visitView } from '../../test/fixtures/fixtures';
import { LiveBridgeProvider, useLiveActions } from '../shell';
import { useStep } from './use-step';

vi.mock('../../lib/endpoints/endpoints', () => ({ getStep: vi.fn(), getRunLogPage: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Watching({ children }: { children: ReactNode }) {
  const { watchRun } = useLiveActions();
  useEffect(() => {
    watchRun('run-1');
  }, [watchRun]);
  return <>{children}</>;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <LiveBridgeProvider>
      <Watching>{children}</Watching>
    </LiveBridgeProvider>
  );
}

function Probe({ step }: { step: string }) {
  const { view, error } = useStep('run-1', step, null);
  const log = view?.visits.at(-1)?.documents.find((item) => item.kind === 'log')?.body;
  return (
    <div>
      {log ? <pre>{log}</pre> : null}
      {error ? <p>{error}</p> : null}
    </div>
  );
}

function Used() {
  const { view } = useStep('run-1', 'implement', null);
  const visit = view?.visits.at(-1);
  return view ? (
    <p data-testid="used">
      {visit?.tokensIn} tokens | {visit?.samples.map((item) => item.at).join(' ')}
    </p>
  ) : null;
}

function Counting() {
  const { view } = useStep('run-1', 'implement', null);
  return <p>{view ? `attempts ${view.visits.map((item) => item.attempt).join(',')}` : 'loading'}</p>;
}

function Choosing({ chosen }: { chosen: number | null }) {
  const { view, attempt } = useStep('run-1', 'implement', chosen);
  return <p>{view ? `index ${attempt} of ${view.visits.length}` : 'loading'}</p>;
}

function runningStep(body: string) {
  return stepView({
    visits: [
      visitView({
        status: 'running',
        documents: [{ kind: 'log', attempt: 1, body, createdAt: '2026-01-01T00:00:00.000Z' }],
      }),
    ],
  });
}

describe('useStep', () => {
  it('selects the visit of a given attempt number, and the latest for null or a number no visit has', async () => {
    const visits = [1, 2, 3].map((attempt) => visitView({ id: attempt, attempt }));
    vi.mocked(getStep).mockResolvedValue(stepView({ visits }));

    const { rerender } = render(<Choosing chosen={2} />, { wrapper: Wrapper });
    expect(await screen.findByText('index 1 of 3')).toBeInTheDocument();

    rerender(<Choosing chosen={null} />);
    expect(screen.getByText('index 2 of 3')).toBeInTheDocument();

    rerender(<Choosing chosen={9} />);
    expect(screen.getByText('index 2 of 3')).toBeInTheDocument();
  });

  it('opens the latest of several visits that share an attempt number', async () => {
    const visits = [
      visitView({ id: 1, attempt: 1 }),
      visitView({ id: 2, attempt: 1 }),
      visitView({ id: 3, attempt: 2 }),
    ];
    vi.mocked(getStep).mockResolvedValue(stepView({ visits }));

    render(<Choosing chosen={1} />, { wrapper: Wrapper });

    expect(await screen.findByText('index 1 of 3')).toBeInTheDocument();
  });

  it('follows the latest visit as a step part brings it, while no attempt is chosen', async () => {
    vi.mocked(getStep).mockResolvedValueOnce(stepView({ visits: [visitView({ id: 1, attempt: 1 })] }));
    render(<Choosing chosen={null} />, { wrapper: Wrapper });
    expect(await screen.findByText('index 0 of 1')).toBeInTheDocument();

    const visits = [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })];
    act(() => receive('step', { key: 'run-1', step: 'implement', part: { changed: { visits }, removed: [] } }));

    expect(await screen.findByText('index 1 of 2')).toBeInTheDocument();
    expect(getStep).toHaveBeenCalledTimes(1);
  });

  it('watches its step, ignores the parts of another step and applies a part that came during the read to its answer', async () => {
    let finish: (value: ReturnType<typeof stepView>) => void = () => undefined;
    vi.mocked(getStep).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    render(<Choosing chosen={null} />, { wrapper: Wrapper });
    expect(emitted).toHaveBeenCalledWith('step', [{ key: 'run-1', step: 'implement' }]);

    const visits = [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })];
    act(() => receive('step', { key: 'run-1', step: 'plan', part: { view: stepView({ visits: [] }) } }));
    act(() => receive('step', { key: 'run-1', step: 'implement', part: { changed: { visits }, removed: [] } }));
    await act(async () => finish(stepView({ visits: [visitView({ id: 1, attempt: 1 })] })));

    expect(await screen.findByText('index 1 of 2')).toBeInTheDocument();
  });

  it('keeps a watch of its own for each step, so each hook applies only the parts of its step', async () => {
    function Two() {
      const review = useStep('run-1', 'code-review', null).view;
      const implement = useStep('run-1', 'implement', null).view;
      return (
        <p>
          review {review?.visits.length ?? 'none'} implement {implement?.visits.length ?? 'none'}
        </p>
      );
    }
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1 })] }));
    render(<Two />, { wrapper: Wrapper });
    await screen.findByText('review 1 implement 1');
    expect(emitted.mock.calls.filter(([name]) => name === 'step').at(-1)).toEqual([
      'step',
      [
        { key: 'run-1', step: 'code-review' },
        { key: 'run-1', step: 'implement' },
      ],
    ]);

    const visits = [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })];
    act(() => receive('step', { key: 'run-1', step: 'implement', part: { changed: { visits }, removed: [] } }));

    expect(await screen.findByText('review 1 implement 2')).toBeInTheDocument();
  });

  it('reads once on open, and again only after a reconnect', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1 })] }));
    render(<Choosing chosen={null} />, { wrapper: Wrapper });
    await screen.findByText('index 0 of 1');
    act(() => receive('connect'));
    await act(async () => {});
    expect(getStep).toHaveBeenCalledTimes(1);

    act(() => receive('disconnect'));
    act(() => receive('connect'));
    await waitFor(() => expect(getStep).toHaveBeenCalledTimes(2));
  });

  it('shows the step from GET on mount', async () => {
    vi.mocked(getStep).mockResolvedValue(runningStep('first line'));

    render(<Probe step="implement" />, { wrapper: Wrapper });

    expect(await screen.findByText('first line')).toBeInTheDocument();
    expect(getStep).toHaveBeenCalledWith('run-1', 'implement');
  });

  it('merges a log event for the watched step and ignores other steps', async () => {
    vi.mocked(getStep).mockResolvedValue(runningStep('first line'));
    render(<Probe step="implement" />, { wrapper: Wrapper });
    await screen.findByText('first line');

    act(() => receive('log', { key: 'run-1', step: 'plan', at: 0, text: 'other step' }));
    expect(screen.queryByText('other step')).not.toBeInTheDocument();

    act(() => receive('log', { key: 'run-1', step: 'implement', at: 0, text: 'second line' }));
    expect(await screen.findByText('second line')).toBeInTheDocument();
    expect(screen.queryByText('first line')).not.toBeInTheDocument();
  });

  it('gives a running agent step the samples and usage its attempt pushed, with no text', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'running' })] }));
    render(<Used />, { wrapper: Wrapper });
    await screen.findByTestId('used');

    const push = (samples: { at: string; cpu: number; memory: number; source: string }[], tokensIn: number) =>
      act(() =>
        receive('log', { key: 'run-1', step: 'implement', samples, usage: { tokensIn, tokensOut: 2, usd: 1 } }),
      );
    push([{ at: 't1', cpu: 1, memory: 2, source: 'agent' }], 10);
    push([{ at: 't2', cpu: 3, memory: 4, source: 'agent' }], 20);

    await waitFor(() => expect(screen.getByTestId('used')).toHaveTextContent('20 tokens | t1 t2'));
  });

  it('shows the message of a rejected 404 ApiError', async () => {
    vi.mocked(getStep).mockRejectedValue(new ApiError(404, 'step is gone'));

    render(<Probe step="implement" />, { wrapper: Wrapper });

    expect(await screen.findByText('step is gone')).toBeInTheDocument();
  });

  it('shows no next attempt when a refetch already holds the attempt of a stale log', async () => {
    vi.mocked(getStep).mockResolvedValueOnce(runningStep('first line'));
    render(<Counting />, { wrapper: Wrapper });
    await screen.findByText('attempts 1');

    let finish: (value: ReturnType<typeof stepView>) => void = () => undefined;
    vi.mocked(getStep).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    act(() => receive('disconnect'));
    act(() => receive('connect'));
    act(() => receive('log', { key: 'run-1', step: 'implement', at: 0, text: 'last output' }));
    await act(async () => finish(stepView({ visits: [visitView({ status: 'done' })] })));

    expect(await screen.findByText('attempts 1')).toBeInTheDocument();
  });

  it('shows the same log and samples to a client that joined mid-step as to one that watched from the start', async () => {
    const sample = (at: string) => ({ at, cpu: 1, memory: 2, source: 'agent' });
    const running = (body: string, samples: ReturnType<typeof sample>[]) =>
      stepView({
        visits: [
          visitView({
            status: 'running',
            samples,
            documents: [{ kind: 'log', attempt: 1, body, createdAt: '2026-01-01T00:00:00.000Z' }],
          }),
        ],
      });
    vi.mocked(getStep).mockResolvedValueOnce(running('', []));
    const watching = render(<Shown name="watching" />, { wrapper: Wrapper });
    await screen.findByTestId('watching');
    const part = (at: number, text: string, samples: ReturnType<typeof sample>[]) =>
      act(() => receive('log', { key: 'run-1', step: 'implement', at, text, samples }));
    part(0, 'one\n', [sample('t1')]);
    part(4, 'two\n', [sample('t2')]);

    vi.mocked(getStep).mockResolvedValueOnce(running('one\ntwo\n', [sample('t1'), sample('t2')]));
    vi.mocked(getRunLogPage).mockResolvedValue({ text: 'one\ntwo\n', from: 0, length: 8, messages: [] });
    const joining = render(<Shown name="joining" />, { wrapper: Wrapper });
    await screen.findByTestId('joining');
    part(8, 'three\n', [sample('t3')]);
    part(14, 'four\n', []);

    await waitFor(() => expect(screen.getByTestId('joining')).toHaveTextContent('four'));
    expect(screen.getByTestId('joining').textContent).toBe(screen.getByTestId('watching').textContent);
    expect(screen.getByTestId('watching')).toHaveTextContent('one two three four | t1 t2 t3');
    expect(getRunLogPage).toHaveBeenCalledTimes(1);
    watching.unmount();
    joining.unmount();
  });
});

function Shown({ name }: { name: string }) {
  const { view } = useStep('run-1', 'implement', null);
  const visit = view?.visits.at(-1);
  const log = visit?.documents.find((item) => item.kind === 'log')?.body ?? '';
  return view ? (
    <p data-testid={name}>
      {log.replaceAll('\n', ' ').trim()} | {visit?.samples.map((item) => item.at).join(' ')}
    </p>
  ) : null;
}
