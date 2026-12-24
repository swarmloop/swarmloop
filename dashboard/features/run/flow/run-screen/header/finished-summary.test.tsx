import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { getStep } from '../../../../../lib/endpoints/endpoints';
import { flowView, stepView, visitView } from '../../../../../test/fixtures/fixtures';
import { LiveBridgeProvider } from '../../../../shell';
import { FinishedSummary } from './finished-summary';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({ getStep: vi.fn() }));
vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);

function Wrapper({ children }: { children: ReactNode }) {
  return <LiveBridgeProvider>{children}</LiveBridgeProvider>;
}

describe('FinishedSummary', () => {
  it('shows the review report of a finished run, read from the code-review step', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        step: 'code-review',
        report: 'All four reviewers agree: ready to merge.',
        visits: [visitView({ status: 'done' })],
      }),
    );
    render(<FinishedSummary flow={flowView({ status: 'done' })} />, { wrapper: Wrapper });
    expect(await screen.findByText('All four reviewers agree: ready to merge.')).toBeInTheDocument();
    expect(getStep).toHaveBeenCalledWith('run-1', 'code-review');
  });

  it('keeps the report it read when the run page changes but the code review chip does not', async () => {
    const report = (text: string) =>
      stepView({ step: 'code-review', report: text, visits: [visitView({ status: 'done' })] });
    const done = (updatedAt: string) =>
      flowView({
        status: 'done',
        updatedAt,
        phases: [
          { phase: 'code review', steps: [{ name: 'code-review', status: 'done', current: false, attempts: 1 }] },
        ],
      });
    vi.mocked(getStep).mockResolvedValue(report('First report.'));
    const { rerender } = render(<FinishedSummary flow={done('2026-01-01T00:00:00.000Z')} />, { wrapper: Wrapper });
    expect(await screen.findByText('First report.')).toBeInTheDocument();

    vi.mocked(getStep).mockResolvedValue(report('Second report.'));
    rerender(<FinishedSummary flow={done('2026-01-01T00:05:00.000Z')} />);
    expect(await screen.findByText('First report.')).toBeInTheDocument();
    expect(screen.queryByText('Second report.')).toBeNull();
  });

  it('shows the cost of a finished epic and no list of its tasks', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({ step: 'code-review', report: 'Ready.', visits: [visitView({ status: 'done' })] }),
    );
    const tasks = [
      { id: 'a', index: 0, title: 'Add the column', files: [], proof: 'a', depends: [], status: 'merged' as const },
    ];
    render(
      <FinishedSummary flow={flowView({ status: 'done', tasks, epic: { usd: 9, durationMs: 1000, workedMs: 500 } })} />,
      {
        wrapper: Wrapper,
      },
    );

    expect(await screen.findByText('Ready.')).toBeInTheDocument();
    expect(screen.getByText('Cost $9.00')).toBeInTheDocument();
    expect(screen.queryByText('Add the column')).toBeNull();
  });
});
