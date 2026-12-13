import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveBridgeProvider, useLiveActions } from '../../../shell';
import { QueryWrapper } from '../../../../test/render/query-wrapper';
import { getRunFiles, getStep, getStepEvents, getRunLogPage } from '../../../../lib/endpoints/endpoints';
import { stepView, visitView } from '../../../../test/fixtures/fixtures';
import { StepDetail } from './index';

vi.mock('../../../../lib/endpoints/endpoints', () => ({
  getRunFiles: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLog: vi.fn(),
  getRunLogPage: vi.fn(),
}));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

function Watch() {
  const { watchRun } = useLiveActions();
  useEffect(() => watchRun('run-1'), [watchRun]);
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <Watch />
        {children}
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

const checks = [
  { name: 'requirements', decision: 'decision: ok', body: 'all met' },
  { name: 'security', decision: 'decision: return', body: 'token leaked' },
];

function open(path: string) {
  window.history.pushState(null, '', path);
  render(
    <StepDetail runKey="run-1" step="code-review" live={false} revision="r1" visitMark="2:done" now={0} attempts={2} />,
    {
      wrapper: Wrapper,
    },
  );
}

describe('StepDetail and the run path', () => {
  beforeEach(() => {
    vi.mocked(getRunFiles).mockResolvedValue({ images: [], attachments: [], checkFiles: [] });
    vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
    vi.mocked(getRunLogPage).mockResolvedValue(null);
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        checks,
        visits: [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })],
      }),
    );
  });

  it('opens the check the path names', async () => {
    open('/runs/run-1/code-review/1/security');

    expect(await screen.findByText('token leaked')).toBeInTheDocument();
  });

  it('writes the picked attempt, and none for the latest, as history entries that Back undoes', async () => {
    const user = userEvent.setup({ delay: null });
    open('/runs/run-1/code-review');
    await screen.findByRole('button', { name: '1' });

    await user.click(screen.getByRole('button', { name: '1' }));
    expect(window.location.pathname).toBe('/runs/run-1/code-review/1');

    await user.click(screen.getByRole('button', { name: '2' }));
    expect(window.location.pathname).toBe('/runs/run-1/code-review');

    window.history.back();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/runs/run-1/code-review/1'));
    expect(screen.getByRole('button', { name: '1' })).toHaveClass('MuiButton-outlined');
  });

  it('writes the shown attempt with the picked check', async () => {
    const user = userEvent.setup({ delay: null });
    open('/runs/run-1/code-review/1');

    await user.click(await screen.findByRole('button', { name: 'security return' }));

    expect(window.location.pathname).toBe('/runs/run-1/code-review/1/security');
  });

  it('writes the latest attempt when the path names none', async () => {
    const user = userEvent.setup({ delay: null });
    open('/runs/run-1/code-review');

    await user.click(await screen.findByRole('button', { name: 'requirements ok' }));

    expect(window.location.pathname).toBe('/runs/run-1/code-review/2/requirements');
  });
});
