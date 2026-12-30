import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { getFlow, replayStep, resumeRun, skipTask, stopRun } from '../../lib/endpoints/endpoints';
import { emitted, receive } from '../../test/environment/fake-socket';
import { flowView } from '../../test/fixtures/fixtures';
import { LiveBridgeProvider } from '../shell';
import { useRunFlow } from './use-run-flow';

vi.mock('../../lib/endpoints/endpoints', () => ({
  getCommand: vi.fn(),
  getFlow: vi.fn(),
  stopRun: vi.fn(),
  replayStep: vi.fn(),
  resumeRun: vi.fn(),
  skipTask: vi.fn(),
}));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** What a run's command answers when its end was not awaited: the run as it stands, with its receipt. */
const answered = { key: 'run-1', status: 'running', commandId: 'c-1', revision: 4, state: 'working' } as const;

function Probe({ runKey }: { runKey: string }) {
  const { flow, error } = useRunFlow(runKey);
  return (
    <div>
      {flow ? <p>{flow.name}</p> : null}
      {error ? <p>{error}</p> : null}
    </div>
  );
}

describe('useRunFlow', () => {
  it('shows a running reviewer as the flow view says it, and reads no log for it', async () => {
    const step = 'code-review-quality';
    const reviewing = (status: string) =>
      flowView({
        name: `Review ${status}`,
        currentStep: 'code-review',
        phases: [{ phase: 'code-review', steps: [{ name: step, status, current: true, attempts: 0 }] }],
      });
    vi.mocked(getFlow).mockResolvedValue(reviewing('running'));

    function ReviewProbe({ runKey }: { runKey: string }) {
      const { flow } = useRunFlow(runKey);
      return <p>{flow ? `${flow.name}: ${flow.phases[0].steps[0].status}` : 'Loading'}</p>;
    }

    render(<ReviewProbe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Review running: running');
    act(() => receive('flow', { key: 'run-1', view: reviewing('done') }));

    expect(await screen.findByText('Review done: done')).toBeInTheDocument();
  });

  it('applies the flow from GET /runs/:key on mount', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ name: 'Flow one' }));

    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Flow one')).toBeInTheDocument();
    expect(getFlow).toHaveBeenCalledWith('run-1');
  });

  it('applies a flow event for the same run', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ name: 'Flow one' }));
    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Flow one');

    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow two' }) }));

    expect(await screen.findByText('Flow two')).toBeInTheDocument();
  });

  it('ignores a flow event for another run', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ name: 'Flow one' }));
    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Flow one');

    act(() => receive('flow', { key: 'run-2', view: flowView({ key: 'run-2', name: 'Other run' }) }));

    expect(screen.queryByText('Other run')).not.toBeInTheDocument();
    expect(screen.getByText('Flow one')).toBeInTheDocument();
  });

  it('emits watch on mount and again on connect', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView());
    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Run one');

    expect(emitted).toHaveBeenNthCalledWith(1, 'watch', 'run-1');

    act(() => receive('connect'));

    expect(emitted).toHaveBeenNthCalledWith(2, 'watch', 'run-1');
  });

  it('shows the message when the load is rejected', async () => {
    vi.mocked(getFlow).mockRejectedValue(new Error('run is gone'));

    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('run is gone')).toBeInTheDocument();
  });
  it('shows the message of a rejected 404 ApiError', async () => {
    vi.mocked(getFlow).mockRejectedValue(new ApiError(404, 'run not found'));

    render(<Probe runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('run not found')).toBeInTheDocument();
  });

  it('selects no step on a finished run, and still selects one the person picks', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done', currentStep: 'done' }));
    function SelectProbe() {
      const { flow, selected, selectStep } = useRunFlow('run-1');
      return (
        <div>
          <p>{flow ? `selected: ${selected ?? 'none'}` : 'Loading'}</p>
          <button onClick={() => selectStep('requirements')}>pick</button>
        </div>
      );
    }

    render(<SelectProbe />, { wrapper: LiveBridgeProvider });
    expect(await screen.findByText('selected: none')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'pick' }).click());

    expect(await screen.findByText('selected: requirements')).toBeInTheDocument();
  });

  describe('the tab word', () => {
    function TabProbe() {
      const { flow, tab, selectTab, selectStep } = useRunFlow('run-1');
      return (
        <div>
          <p>{flow ? `tab: ${tab ?? 'none'}` : 'Loading'}</p>
          <button onClick={() => selectTab('output')}>output</button>
          <button onClick={() => selectStep('checks')}>pick checks</button>
        </div>
      );
    }

    it('reads the tab from the URL and writes a picked tab as a new history entry that keeps the step', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView());
      window.history.pushState(null, '', '/runs/run-1/implement');
      render(<TabProbe />, { wrapper: LiveBridgeProvider });
      expect(await screen.findByText('tab: none')).toBeInTheDocument();

      act(() => screen.getByRole('button', { name: 'output' }).click());

      expect(await screen.findByText('tab: output')).toBeInTheDocument();
      expect(window.location.pathname + window.location.search).toBe('/runs/run-1/implement?tab=output');

      act(() => screen.getByRole('button', { name: 'pick checks' }).click());

      expect(window.location.pathname + window.location.search).toBe('/runs/run-1/checks?tab=output');
      act(() => window.history.back());
      await vi.waitFor(() => expect(window.location.pathname).toBe('/runs/run-1/implement'));
      expect(window.location.search).toBe('?tab=output');
    });
  });

  describe('the open step in the path', () => {
    function PathProbe() {
      const { flow, selected, selectStep, startReplay, resumeRun: resume } = useRunFlow('run-1');
      return (
        <div>
          <p>{flow ? `selected: ${selected ?? 'none'}` : 'Loading'}</p>
          <button onClick={() => selectStep('requirements')}>pick requirements</button>
          <button onClick={() => selectStep('checks')}>pick checks</button>
          <button onClick={() => void startReplay('plan', 'p', ['planning'])}>replay</button>
          <button onClick={resume}>resume</button>
        </div>
      );
    }

    it('shows the step the path names, and a person picking another pushes it as a history entry', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ currentStep: 'implement' }));
      window.history.pushState(null, '', '/runs/run-1/plan');
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      expect(await screen.findByText('selected: plan')).toBeInTheDocument();

      act(() => screen.getByRole('button', { name: 'pick requirements' }).click());
      expect(window.location.pathname).toBe('/runs/run-1/requirements');
      expect(await screen.findByText('selected: requirements')).toBeInTheDocument();

      act(() => window.history.back());
      expect(await screen.findByText('selected: plan')).toBeInTheDocument();
    });

    it('follows the current step with no history entry, and picking it goes back to the run path', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ currentStep: 'implement' }));
      window.history.pushState(null, '', '/runs/run-1');
      const entries = window.history.length;
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      expect(await screen.findByText('selected: implement')).toBeInTheDocument();
      expect(window.history.length).toBe(entries);

      act(() => receive('flow', { key: 'run-1', view: flowView({ currentStep: 'checks' }) }));
      expect(await screen.findByText('selected: checks')).toBeInTheDocument();
      expect(window.history.length).toBe(entries);
      expect(window.location.pathname).toBe('/runs/run-1');

      act(() => screen.getByRole('button', { name: 'pick requirements' }).click());
      expect(window.location.pathname).toBe('/runs/run-1/requirements');
      act(() => screen.getByRole('button', { name: 'pick checks' }).click());
      expect(window.location.pathname).toBe('/runs/run-1');
    });

    it('goes back to the run path when a replay starts', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done' }));
      vi.mocked(replayStep).mockResolvedValue(answered);
      window.history.pushState(null, '', '/runs/run-1/requirements');
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      await screen.findByText('selected: requirements');

      await act(async () => screen.getByRole('button', { name: 'replay' }).click());

      expect(window.location.pathname).toBe('/runs/run-1');
    });

    it('keeps a word changed while a resume is pending when the follow writes the run path', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
      let finish: (() => void) | undefined;
      vi.mocked(resumeRun).mockReturnValue(
        new Promise((resolve) => {
          finish = () => resolve(answered);
        }),
      );
      window.history.pushState(null, '', '/runs/run-1/requirements');
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      await screen.findByText('selected: requirements');

      act(() => screen.getByRole('button', { name: 'resume' }).click());
      act(() => window.history.pushState(null, '', '/runs/run-1/requirements?tab=output'));
      await act(async () => finish?.());

      // The person opened something else meanwhile, so the answer does not move the page.
      expect(window.location.pathname).toBe('/runs/run-1/requirements');
      expect(window.location.search).toBe('?tab=output');
    });

    it('moves a pending resume to the run path when nothing was opened meanwhile', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
      let finish: (() => void) | undefined;
      vi.mocked(resumeRun).mockReturnValue(
        new Promise((resolve) => {
          finish = () => resolve(answered);
        }),
      );
      window.history.pushState(null, '', '/runs/run-1/requirements');
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      await screen.findByText('selected: requirements');

      act(() => screen.getByRole('button', { name: 'resume' }).click());
      expect(window.location.pathname).toBe('/runs/run-1/requirements');
      await act(async () => finish?.());

      expect(window.location.pathname).toBe('/runs/run-1');
    });

    it('keeps a step opened while a taken resume is at work when the resume ends', async () => {
      vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
      vi.mocked(resumeRun).mockResolvedValue({
        taken: true,
        key: 'run-1',
        commandId: 'c-1',
        revision: 4,
        state: 'working',
      });
      window.history.pushState(null, '', '/runs/run-1/requirements');
      render(<PathProbe />, { wrapper: LiveBridgeProvider });
      await screen.findByText('selected: requirements');

      await act(async () => screen.getByRole('button', { name: 'resume' }).click());
      act(() => screen.getByRole('button', { name: 'pick checks' }).click());
      act(() =>
        receive('command', {
          commandId: 'c-1',
          part: {
            view: { commandId: 'c-1', type: 'resume', state: 'succeeded', value: { key: 'run-1' }, error: null },
          },
        }),
      );
      await act(async () => {});

      expect(window.location.pathname).toBe('/runs/run-1/checks');
    });
  });

  it('loads the flow again on reload after a failed load', async () => {
    vi.mocked(getFlow).mockRejectedValueOnce(new Error('run is gone')).mockResolvedValue(flowView());
    function ReloadProbe() {
      const { flow, error, reload } = useRunFlow('run-1');
      return (
        <div>
          {flow ? <p>{flow.name}</p> : null}
          {error ? <p>{error}</p> : null}
          <button onClick={reload}>again</button>
        </div>
      );
    }

    render(<ReloadProbe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('run is gone');
    act(() => screen.getByRole('button', { name: 'again' }).click());

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(screen.queryByText('run is gone')).not.toBeInTheDocument();
  });

  it('rejects a stop that failed and leaves the run as it was, and marks it stopped when the stop worked', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running' }));
    vi.mocked(stopRun).mockRejectedValueOnce(new Error('stop refused')).mockResolvedValue(answered);
    const outcomes: string[] = [];
    function StopProbe() {
      const { flow, stopRun: stop } = useRunFlow('run-1');
      return (
        <div>
          {flow ? <p>{`status: ${flow.status}`}</p> : null}
          <button
            onClick={() =>
              void stop().then(
                () => outcomes.push('stopped'),
                (cause: Error) => outcomes.push(cause.message),
              )
            }
          >
            stop
          </button>
        </div>
      );
    }

    render(<StopProbe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('status: running');
    await act(async () => screen.getByRole('button', { name: 'stop' }).click());
    expect(outcomes).toEqual(['stop refused']);
    expect(screen.getByText('status: running')).toBeInTheDocument();

    await act(async () => screen.getByRole('button', { name: 'stop' }).click());

    expect(outcomes).toEqual(['stop refused', 'stopped']);
    expect(await screen.findByText('status: failed')).toBeInTheDocument();
  });

  it('puts the upload ids in the replay body only when there are some', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done' }));
    vi.mocked(replayStep).mockResolvedValue(answered);
    function ReplayProbe() {
      const { flow, startReplay } = useRunFlow('run-1');
      return (
        <div>
          {flow ? <p>loaded</p> : null}
          <button onClick={() => void startReplay('implementation', 'p', ['planning'])}>plain</button>
          <button onClick={() => void startReplay('implementation', 'p', ['planning'], ['u1'])}>with files</button>
        </div>
      );
    }

    render(<ReplayProbe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('loaded');
    await act(async () => screen.getByRole('button', { name: 'plain' }).click());
    await act(async () => screen.getByRole('button', { name: 'with files' }).click());

    expect(vi.mocked(replayStep).mock.calls).toEqual([
      ['run-1', 'implementation', { prompt: 'p', phases: ['planning'] }],
      ['run-1', 'implementation', { prompt: 'p', phases: ['planning'], attachments: ['u1'] }],
    ]);
  });

  it('keeps the clock ticking for a waiting epic that has an estimate', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const doneAt = new Date(Date.now() + 60_000).toISOString();
      vi.mocked(getFlow).mockResolvedValue(
        flowView({ status: 'waiting', name: 'Epic flow', eta: { leftMs: 60_000, doneAt } }),
      );
      const Clock = () => <p>{useRunFlow('run-1').now - Date.parse(doneAt)}</p>;
      render(<Clock />, { wrapper: LiveBridgeProvider });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('-60000')).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(screen.getByText('-50000')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the run's figures and its task runs' cost from flow parts, with no request, and never from another run's part", async () => {
    const withTask = flowView({
      tasks: [
        {
          id: 'a',
          index: 0,
          title: 'a',
          files: [],
          proof: '',
          depends: [],
          status: 'running',
          run: { key: 'run-1-a', state: 'working', currentStep: 'implement', usd: 1, durationMs: 0 },
        },
      ],
    });
    vi.mocked(getFlow).mockResolvedValue(withTask);
    function Numbers() {
      const { flow } = useRunFlow('run-1');
      return flow ? (
        <p>
          {flow.metrics.usd}/{flow.metrics.tokens}/{flow.tasks?.[0]?.run?.usd}
        </p>
      ) : null;
    }
    render(<Numbers />, { wrapper: LiveBridgeProvider });
    await screen.findByText('0/0/1');
    act(() => receive('flow', { key: 'run-1', view: withTask }));
    vi.mocked(getFlow).mockClear();

    act(() =>
      receive('flow', { key: 'run-1', changed: { metrics: { ...withTask.metrics, usd: 2, tokens: 40 } }, removed: [] }),
    );
    expect(await screen.findByText('2/40/1')).toBeInTheDocument();
    const task = withTask.tasks?.[0];
    const spent = { ...task, run: { ...task?.run, usd: 4 } };
    act(() => receive('flow', { key: 'run-1', changed: { tasks: [spent] }, removed: [] }));
    expect(await screen.findByText('2/40/4')).toBeInTheDocument();
    act(() => receive('flow', { key: 'other', changed: { metrics: { ...withTask.metrics, usd: 9 } }, removed: [] }));

    expect(screen.getByText('2/40/4')).toBeInTheDocument();
    expect(getFlow).not.toHaveBeenCalled();
  });

  it('keeps the fetched figures after a Retry until a flow part of the run changes them', async () => {
    const fetched = flowView();
    vi.mocked(getFlow).mockResolvedValue({ ...fetched, metrics: { ...fetched.metrics, usd: 7, tokens: 700 } });
    function Page() {
      const { flow, reload } = useRunFlow('run-1');
      return (
        <div>
          {flow ? (
            <p>
              {flow.metrics.usd}/{flow.metrics.tokens}
            </p>
          ) : null}
          <button onClick={reload}>Retry</button>
        </div>
      );
    }
    render(<Page />, { wrapper: LiveBridgeProvider });
    await screen.findByText('7/700');

    act(() => screen.getByText('Retry').click());
    await act(async () => {});
    expect(screen.getByText('7/700')).toBeInTheDocument();

    act(() =>
      receive('flow', { key: 'run-1', view: { ...fetched, metrics: { ...fetched.metrics, usd: 7, tokens: 700 } } }),
    );
    act(() =>
      receive('flow', { key: 'run-1', changed: { metrics: { ...fetched.metrics, usd: 8, tokens: 800 } }, removed: [] }),
    );
    expect(await screen.findByText('8/800')).toBeInTheDocument();
  });
});

describe('useRunFlow with a command the server took', () => {
  function CommandProbe({ runKey }: { runKey: string }) {
    const { flow, notice, commandError, resumeRun: resume, skipTask: skip } = useRunFlow(runKey);
    return (
      <div>
        {flow ? <p>{`status: ${flow.status}`}</p> : null}
        {notice ? <p>{notice}</p> : null}
        {commandError ? <p role="alert">{commandError}</p> : null}
        <button onClick={() => resume()}>resume</button>
        <button onClick={() => void skip('task-1')}>skip one</button>
        <button onClick={() => void skip('task-2')}>skip two</button>
      </div>
    );
  }

  const ended = (commandId: string, state: 'succeeded' | 'failed', error: string | null = null) => ({
    commandId,
    type: 'resume',
    state,
    value: state === 'succeeded' ? { key: 'run-1' } : null,
    error: error === null ? null : { message: error },
  });

  it('shows a taken resume as taken with no working state, then the error of its end', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
    let answer: (value: Awaited<ReturnType<typeof resumeRun>>) => void = () => undefined;
    vi.mocked(resumeRun).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    render(<CommandProbe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('status: failed');
    vi.useFakeTimers();

    try {
      act(() => screen.getByRole('button', { name: 'resume' }).click());
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.queryByText(/still at work/)).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('status: failed')).toBeInTheDocument();

      await act(async () => answer({ taken: true, key: 'run-1', commandId: 'c-1', revision: 4, state: 'working' }));
      expect(screen.getByText(/Resume was taken and is still at work/)).toBeInTheDocument();
      expect(screen.getByText('status: failed')).toBeInTheDocument();
      await act(async () =>
        receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'failed', 'the step refuses') } }),
      );
      expect(screen.getByRole('alert')).toHaveTextContent('Resume failed: the step refuses');
      expect(screen.queryByText(/still at work/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the notice when a taken resume succeeds, with no error', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
    vi.mocked(resumeRun).mockResolvedValue({
      taken: true,
      key: 'run-1',
      commandId: 'c-1',
      revision: 4,
      state: 'working',
    });
    render(<CommandProbe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('status: failed');
    act(() => screen.getByRole('button', { name: 'resume' }).click());
    await screen.findByText(/still at work/);

    act(() => receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'succeeded') } }));

    await vi.waitFor(() => expect(screen.queryByText(/still at work/)).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('watches two taken skips in turn, and shows the error of the second one when it fails', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running' }));
    vi.mocked(skipTask)
      .mockResolvedValueOnce({ taken: true, key: 'run-1', commandId: 'c-1', revision: 4, state: 'working' })
      .mockResolvedValueOnce({ taken: true, key: 'run-1', commandId: 'c-2', revision: 4, state: 'working' });
    render(<CommandProbe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('status: running');
    act(() => screen.getByRole('button', { name: 'skip one' }).click());
    act(() => screen.getByRole('button', { name: 'skip two' }).click());
    await screen.findByText(/still at work/);

    act(() => receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'succeeded') } }));
    act(() => receive('command', { commandId: 'c-2', part: { view: ended('c-2', 'failed', 'the task is merged') } }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Skip failed: the task is merged');
  });

  it('clears the error of an earlier taken resume when a new resume is sent', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'failed' }));
    vi.mocked(resumeRun)
      .mockResolvedValueOnce({ taken: true, key: 'run-1', commandId: 'c-1', revision: 4, state: 'working' })
      .mockReturnValueOnce(new Promise(() => undefined));
    render(<CommandProbe runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await screen.findByText('status: failed');
    act(() => screen.getByRole('button', { name: 'resume' }).click());
    await screen.findByText(/still at work/);
    act(() => receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'failed', 'the step refuses') } }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Resume failed: the step refuses');

    act(() => screen.getByRole('button', { name: 'resume' }).click());

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
