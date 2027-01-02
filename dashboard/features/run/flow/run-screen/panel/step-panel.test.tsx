import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StepPanel } from './step-panel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getConversation, getStep, getStepEvents } from '../../../../../lib/endpoints/endpoints';
import { REASON } from '@contract/states/run-state';
import { NEEDS_ANSWERS } from '@contract/reasons/reason-words';
import { stepView, visitView } from '../../../../../test/fixtures/fixtures';
import { commandEvents, stepEvent } from '../../../../../test/fixtures/step-events';

const input = stepEvent(1, {
  kind: 'input.received',
  name: 'pipelineRef',
  inputKind: 'pipeline_ref',
  documentId: 'absent',
  summary: 'absent',
});

vi.mock('../../../../../lib/endpoints/endpoints', () => ({
  getConversation: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
}));
vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);

import { PanelWrapper, panelProps, renderPanel, type PanelOptions } from '../../../../../test/render/panel-render';

function detail(options: PanelOptions = {}) {
  return renderPanel({ ...options });
}

beforeEach(() => {
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockResolvedValue(stepView());
});

describe('StepPanel', () => {
  it('reads a relaunched step as not started and keeps its old visit as an earlier attempt', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1, status: 'done' })] }));
    detail({ boardStatus: 'idle', attempts: 1 });

    expect(await screen.findByText('Not started')).toBeInTheDocument();
    expect(screen.queryByText('done')).toBeNull();
    expect(screen.getByRole('button', { name: /1/ })).toBeInTheDocument();
  });

  it('reads a relaunched checks step with commands as not started, not as its counts', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        step: 'checks',
        commands: [
          {
            attempt: 'a',
            index: 0,
            repo: 'r',
            command: 'lint',
            name: 'lint',
            status: 'passed',
            startedAt: null,
            endedAt: null,
            exitCode: 0,
          },
        ],
        visits: [visitView({ id: 1, attempt: 1, status: 'done' })],
      }),
    );
    detail({ step: 'checks', boardStatus: 'idle', attempts: 1 });

    expect(await screen.findByText('Not started')).toBeInTheDocument();
    expect(screen.queryByText('done')).toBeNull();
  });

  it('shows the status of its visit when the board does not say idle', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1, status: 'done' })] }));
    detail({ boardStatus: 'done', attempts: 1 });

    expect(await screen.findByText('done')).toBeInTheDocument();
    expect(screen.queryByText('Not started')).toBeNull();
  });

  it('sets the 16 px under the tabs once at the tab body', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({ step: 'checks', commands: [], visits: [visitView({ id: 1, attempt: 1, status: 'done' })] }),
    );
    detail({ step: 'checks' });

    const first = await screen.findByText('This visit has no check commands.');
    const body = screen.getByRole('tabpanel');
    expect(first.parentElement).toBe(body);
    expect(body).toHaveStyle({ paddingTop: '16px' });
    expect(screen.getByText('This step started no container.').parentElement).toBe(body);
    expect(screen.getByText('This step started no container.')).toHaveStyle({ marginTop: '16px' });
  });

  it('shows the step name with its state once the step loads', async () => {
    detail();

    expect(screen.getByText('implement')).toBeInTheDocument();
    expect(await screen.findByText('done')).toBeInTheDocument();
  });

  it('shows no chip on Output before it is read, whatever the run-wide event cursor is', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 7 }));
    detail();

    await screen.findByText('done');
    expect(screen.getByRole('tab', { name: /^Output/ }).querySelector('[data-count-chip]')).toBeNull();
    expect(getStepEvents).not.toHaveBeenCalled();
  });

  it('counts the Output tab with the rows Output shows, not the events behind them', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 7 }));
    vi.mocked(getStepEvents).mockResolvedValue({
      events: [
        stepEvent(1, {
          kind: 'agent.launched',
          runtime: 'claude',
          model: 'opus',
          tools: 'write',
          chatId: null,
          resumed: false,
        }),
        stepEvent(2, { kind: 'agent.message', text: 'Looking around', chars: 14 }),
        ...commandEvents(3, 's', { executable: 'make' }),
      ],
      next: null,
    });
    detail({ tab: 'output' });

    const tab = screen.getByRole('tab', { name: /^Output/ });
    await waitFor(() => expect(tab.querySelector('[data-count-chip]')).toHaveTextContent('2'));
  });

  it('shows no chip on Output for a step with no events', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 0 }));
    detail();

    await screen.findByText('done');
    expect(screen.getByRole('tab', { name: /^Output/ }).querySelector('[data-count-chip]')).toBeNull();
  });

  it('shows the load error text', async () => {
    vi.mocked(getStep).mockRejectedValue(new Error('step is gone'));

    detail();

    expect(await screen.findByText('step is gone')).toBeInTheDocument();
  });

  it('shows a skeleton and no empty text while the step loads', async () => {
    vi.mocked(getStep).mockReturnValue(new Promise(() => undefined));

    detail();

    expect(await screen.findByLabelText('Loading the step')).toBeInTheDocument();
    expect(screen.queryByText('This step has not run.')).toBeNull();
  });

  it('offers Retry after an error and loads the step again', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getStep).mockRejectedValueOnce(new Error('step is gone'));

    detail();

    expect(await screen.findByText('step is gone')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('done')).toBeInTheDocument();
    expect(screen.queryByText('step is gone')).toBeNull();
  });

  it('calls onReplay from Run again', async () => {
    const user = userEvent.setup({ delay: null });
    const onReplay = vi.fn();
    detail({ onReplay });

    await user.click(await screen.findByRole('button', { name: 'Run again' }));

    expect(onReplay).toHaveBeenCalledTimes(1);
  });

  it('shows Resume only when onResume is passed', async () => {
    const user = userEvent.setup({ delay: null });
    const onResume = vi.fn();
    detail({ onResume, flow: { state: 'waiting', stateReason: { code: NEEDS_ANSWERS, message: 'Waiting' } } });

    await user.click(await screen.findByRole('button', { name: 'Resume' }));

    expect(onResume).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }));
  });

  it('shows a failed server step with one filled action, tooltips, no agent numbers and a plain divider', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        descriptor: { name: 'pipeline', kind: 'server' },
        eventsCursor: 5,
        visits: [visitView({ status: 'failed', usd: 2, tokensIn: 5, tokensOut: 6, cpuPeak: 70 })],
      }),
    );
    vi.mocked(getStepEvents).mockResolvedValue({
      events: [
        input,
        ...commandEvents(2, 's', { executable: 'make', exitCode: 2, actor: 'server' }),
        stepEvent(9, { kind: 'attempt.finished', route: 'return', summary: 'HTTP 503' }),
      ],
      next: null,
    });
    detail({
      tab: 'output',
      step: 'pipeline',
      runStatus: 'failed',
      onReplay: vi.fn(),
      onResume: vi.fn(),
      flow: { state: 'waiting', stateReason: { code: REASON.ciNotRun, message: 'CI did not run its jobs.' } },
    });

    const again = await screen.findByRole('button', { name: /^(Retry|Run again)$/ });
    expect(screen.queryByRole('button', { name: 'Re-run CI' })).toBeNull();
    expect(again).toHaveClass('MuiButton-outlined');
    expect(document.querySelectorAll('.MuiButton-contained')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Step menu' }));
    expect(await screen.findByRole('menuitem', { name: /Re-run CI/ })).toHaveAttribute(
      'title',
      'Starts the CI pipeline again',
    );
    await user.keyboard('{Escape}');
    await user.hover(again);
    expect(await screen.findByText('Starts this step again from the beginning')).toBeInTheDocument();

    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.queryByText(/ in$| out$/)).toBeNull();
    expect(screen.queryByText(/cpu/i)).toBeNull();
    expect(screen.queryByText(/pipelineRef/)).toBeNull();
    expect(screen.getByRole('link', { name: '1 problem' })).toHaveStyle({ color: 'rgb(211, 47, 47)' });
    const divider = screen.getByRole('separator');
    expect(divider).not.toHaveStyle({ borderRadius: '999px' });
    expect(divider.children[0]).not.toHaveStyle({ borderStyle: 'solid' });
  });

  it('hides Resume without onResume', async () => {
    detail();

    await screen.findByText('implement');
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });

  describe('which actions the header offers', () => {
    it('offers neither Run again nor Retry on a finished reviewer step', async () => {
      detail({ step: 'code-review-quality', onReplay: vi.fn() });

      await screen.findByText('done');
      expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('offers no replay while the run is running', async () => {
      detail({ runStatus: 'running', onReplay: vi.fn() });

      await screen.findByText('done');
      expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    });

    it('offers Replay on a visit that waited while the run is running', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'waiting' })] }));
      detail({ runStatus: 'running', onReplay: vi.fn() });

      expect(await screen.findByRole('button', { name: 'Replay' })).toHaveClass('MuiButton-outlined');
      expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    });

    it('offers Replay on a visit that waited when the step reads Will run again', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({ visits: [visitView({ status: 'waiting', attemptId: 'attempt-5' })] }),
      );
      vi.mocked(getConversation).mockResolvedValue({
        composer: 'plan',
        replying: false,
        entries: [
          {
            key: 'ask-implement-attempt-5',
            role: 'planner',
            kind: 'question',
            text: 'Which endpoint?',
            at: '2026-01-01T10:00:00.000Z',
            state: 'taken',
          },
        ],
        revisions: [],
        questions: [],
      });
      detail({ runStatus: 'running', boardStatus: 'again', onReplay: vi.fn() });

      expect(await screen.findByText('Will run again')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Replay' })).toBeInTheDocument();
      expect(await screen.findByText('Waited for the planner')).toBeInTheDocument();
      expect(screen.getByText('Which endpoint?')).toBeInTheDocument();
    });

    it('shows Retry on a failed step', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'failed' })] }));
      detail({ runStatus: 'failed', onReplay: vi.fn() });

      expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });

    it('shows Resume from the actions of the run alone, and none when they omit it', async () => {
      const { unmount } = detail({
        onResume: vi.fn(),
        flow: { state: 'waiting', stateReason: { code: NEEDS_ANSWERS, message: 'Waiting' } },
      });
      expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
      unmount();

      detail({ runStatus: 'failed' });
      await screen.findByText('done');
      expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    });

    it('puts Resume in the step menu for a wait something else ends, and keeps it main for a person-only wait', async () => {
      const user = userEvent.setup({ delay: null });
      const held = detail({
        onResume: vi.fn(),
        flow: { state: 'waiting', stateReason: { code: REASON.loopLimit, message: 'The planner holds this run.' } },
      });
      await user.click(await screen.findByRole('button', { name: 'Step menu' }));
      expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
      expect(await screen.findByRole('menuitem', { name: /Resume/ })).toBeInTheDocument();
      held.unmount();

      detail({
        onResume: vi.fn(),
        flow: { state: 'waiting', stateReason: { code: NEEDS_ANSWERS, message: 'Waiting for your answers' } },
      });
      expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    });

    it('keeps Resume only in the step menu for a failed run, and main for a run its planner passed on', async () => {
      const user = userEvent.setup({ delay: null });
      const failed = detail({
        onResume: vi.fn(),
        flow: { state: 'failed', stateReason: { code: 'STEP_FAILED', message: 'The step failed' } },
      });
      await user.click(await screen.findByRole('button', { name: 'Step menu' }));
      expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
      expect(await screen.findByRole('menuitem', { name: /Resume/ })).toBeInTheDocument();
      failed.unmount();

      detail({
        onResume: vi.fn(),
        flow: { state: 'waiting', stateReason: { code: REASON.passedOn, message: 'Passed on', on: 'person' } },
      });
      expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    });

    it('reads a failed first-round code review as failed, though its chip is idle', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'code-review',
          descriptor: { name: 'code-review', kind: 'agent' },
          visits: [visitView({ status: 'failed' })],
        }),
      );
      detail({
        step: 'code-review',
        runStatus: 'failed',
        flow: {
          phases: [
            { phase: 'code-review', steps: [{ name: 'code-review', status: 'idle', current: true, attempts: 0 }] },
          ],
        },
      });

      expect((await screen.findAllByText('failed')).length).toBeGreaterThan(0);
      expect(screen.queryByText('Not started')).toBeNull();
    });
  });

  it('keeps an opened tab body, with its state, when the run finishes and no step is chosen', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getConversation).mockResolvedValue({
      composer: 'plan',
      replying: false,
      entries: [],
      revisions: [],
      questions: [],
    });
    const props = panelProps({ runStatus: 'running' });
    const { rerender } = render(<StepPanel {...props} urlTab="planner" />, { wrapper: PanelWrapper });
    const box = await screen.findByRole('textbox', { name: 'Message to the planner' });
    await user.click(box);
    await user.paste('a draft');

    rerender(<StepPanel {...props} selected={null} flow={{ ...props.flow, status: 'done' }} urlTab="planner" />);

    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toBe(box);
    expect(box).toHaveValue('a draft');
  });
});
