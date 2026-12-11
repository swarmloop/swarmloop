import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunLog, getStep, getStepEvents } from '../../../../lib/endpoints/endpoints';
import { LiveBridgeProvider } from '../../../shell';
import { QueryWrapper } from '../../../../test/render/query-wrapper';
import { flowView, stepView, visitView } from '../../../../test/fixtures/fixtures';
import { StepWindow } from './step-window';

vi.mock('../../../../lib/endpoints/endpoints', () => ({
  getRunFiles: vi.fn(() => Promise.resolve({ images: [], attachments: [] })),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLog: vi.fn(),
}));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

function window(step: string, status: string, visitStatus: string, actions = ['replay']) {
  const onReplay = vi.fn();
  vi.mocked(getStep).mockResolvedValue(
    stepView({ step, descriptor: { name: step, kind: 'agent' }, visits: [visitView({ status: visitStatus })] }),
  );
  render(
    <StepWindow
      flow={{ ...flowView({ status }), actions } as ReturnType<typeof flowView>}
      step={step}
      attempts={1}
      now={0}
      onReplay={onReplay}
      onResume={vi.fn()}
    />,
    { wrapper: Wrapper },
  );
  return onReplay;
}

beforeEach(() => {
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getRunLog).mockResolvedValue({ text: '', bytes: 0 } as never);
});

describe('StepWindow', () => {
  it('offers neither Run again nor Retry on a finished reviewer step', async () => {
    window('code-review-quality', 'done', 'done');

    expect(await screen.findByText('quality')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('replays a finished step from Run again', async () => {
    const user = userEvent.setup({ delay: null });
    const onReplay = window('implement', 'done', 'done');

    await user.click(await screen.findByRole('button', { name: 'Run again' }));

    expect(onReplay).toHaveBeenCalledWith('implement');
  });

  it('shows Retry on a failed step', async () => {
    window('implement', 'failed', 'failed');

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('reads a failed first-round code review as failed, though its chip is idle', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        step: 'code-review',
        descriptor: { name: 'code-review', kind: 'agent' },
        visits: [visitView({ status: 'failed' })],
      }),
    );
    const flow = flowView({
      status: 'failed',
      currentStep: 'code-review',
      phases: [{ phase: 'code-review', steps: [{ name: 'code-review', status: 'idle', current: true, attempts: 1 }] }],
    });
    render(<StepWindow flow={flow} step="code-review" attempts={1} now={0} onReplay={vi.fn()} onResume={vi.fn()} />, {
      wrapper: Wrapper,
    });

    expect(await screen.findByLabelText('Step status')).toHaveTextContent('failed');
    expect(screen.queryByText('Not started')).toBeNull();
  });

  it('reads a step whose chip is idle as not started, with its old visit kept', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        step: 'checks',
        descriptor: { name: 'checks', kind: 'agent' },
        visits: [visitView({ status: 'done' })],
      }),
    );
    const flow = flowView({
      status: 'running',
      currentStep: 'checks',
      phases: [{ phase: 'checks', steps: [{ name: 'checks', status: 'idle', current: false, attempts: 1 }] }],
      relaunches: [
        { at: '2026-01-01T00:00:00Z', reason: 'Rebased onto main', phases: ['checks'], steps: ['checks'], open: true },
      ],
    });
    render(<StepWindow flow={flow} step="checks" attempts={1} now={0} onReplay={vi.fn()} onResume={vi.fn()} />, {
      wrapper: Wrapper,
    });

    expect(await screen.findByText('Not started')).toBeInTheDocument();
    expect(screen.queryByText('done')).toBeNull();
  });

  it('offers no replay while the run is running', async () => {
    window('implement', 'running', 'done');

    expect(await screen.findByText('implement')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
  });

  it('shows Resume from flow.actions alone, whatever the stored status', async () => {
    window('implement', 'waiting', 'failed', ['resume', 'replay']);
    expect(await screen.findByRole('button', { name: /^Resume/ })).toBeInTheDocument();
  });

  it('shows no Resume when flow.actions does not offer it, though the run failed', async () => {
    window('implement', 'failed', 'failed', ['replay']);
    expect(await screen.findByText('implement')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resume/ })).toBeNull();
  });

  describe('reading the step again', () => {
    const chip = (attempts: number, status: string) => [
      { phase: 'implementation', steps: [{ name: 'implement', status, current: true, attempts }] },
    ];
    const open = (updatedAt: string, attempts: number, status: string) => (
      <StepWindow
        flow={flowView({ status: 'running', currentStep: 'implement', updatedAt, phases: chip(attempts, status) })}
        step="implement"
        attempts={attempts}
        now={0}
        onReplay={vi.fn()}
        onResume={vi.fn()}
      />
    );
    const answer = (visits: number) =>
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'implement',
          descriptor: { name: 'implement', kind: 'agent' },
          visits: Array.from({ length: visits }, (_, index) =>
            visitView({ id: index + 1, attempt: index + 1, status: index + 1 === visits ? 'running' : 'done' }),
          ),
        }),
      );

    it('keeps the view it read while the run page changes but the step chip does not, and shows the new one when a visit starts', async () => {
      answer(1);
      const { rerender } = render(open('2026-01-01T00:00:00.000Z', 1, 'running'), { wrapper: Wrapper });
      expect(await screen.findByText('Attempt 1 of 1')).toBeInTheDocument();

      answer(2);
      rerender(open('2026-01-01T00:05:00.000Z', 1, 'running'));
      expect(await screen.findByText('Attempt 1 of 1')).toBeInTheDocument();
      expect(screen.queryByText('Attempt 2 of 2')).toBeNull();

      rerender(open('2026-01-01T00:06:00.000Z', 2, 'running'));
      expect(await screen.findByText('Attempt 2 of 2')).toBeInTheDocument();
    });

    it('shows the new view when the visit ends, though the attempts are the same', async () => {
      answer(1);
      const { rerender } = render(open('2026-01-01T00:00:00.000Z', 1, 'running'), { wrapper: Wrapper });
      expect(await screen.findByText('Attempt 1 of 1')).toBeInTheDocument();

      answer(2);
      rerender(open('2026-01-01T00:05:00.000Z', 1, 'done'));
      expect(await screen.findByText('Attempt 2 of 2')).toBeInTheDocument();
    });
  });
});
