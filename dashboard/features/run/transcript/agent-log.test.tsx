import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunTranscript } from '../../../lib/endpoints/endpoints';
import { transcriptMessage, transcriptPage } from '../../../test/fixtures/fixtures';
import { LiveBridgeProvider } from '../../shell';
import { AgentLogPanel, type AgentLog } from './agent-log';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getRunTranscript: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const agent: AgentLog = {
  runKey: 'run-1',
  step: 'implement',
  attemptId: 'att-1',
  filesRemoved: false,
  running: true,
  exchanges: [],
};

const wrapper = ({ children }: { children: ReactNode }) => <LiveBridgeProvider>{children}</LiveBridgeProvider>;

beforeEach(() => {
  vi.mocked(getRunTranscript).mockReset();
  vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'reading the plan')]));
});

describe('AgentLogPanel', () => {
  it('is open until the first tool event and collapsed behind show raw log after it', () => {
    const view = render(<AgentLogPanel agent={agent} tools={false} />, { wrapper });
    expect(screen.getByRole('button', { name: 'hide log' })).toHaveAttribute('aria-expanded', 'true');

    view.rerender(<AgentLogPanel agent={agent} tools />);
    expect(screen.getByRole('button', { name: 'show raw log' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps a reader that closed it before the first tool event, and one that opened it after', async () => {
    const user = userEvent.setup({ delay: null });
    const closed = render(<AgentLogPanel agent={agent} tools={false} />, { wrapper });
    await user.click(screen.getByRole('button', { name: 'hide log' }));
    closed.rerender(<AgentLogPanel agent={agent} tools />);
    expect(screen.getByRole('button', { name: 'show raw log' })).toHaveAttribute('aria-expanded', 'false');
    closed.unmount();

    const opened = render(<AgentLogPanel agent={agent} tools />, { wrapper });
    await user.click(screen.getByRole('button', { name: 'show raw log' }));
    opened.rerender(<AgentLogPanel agent={agent} tools />);
    expect(screen.getByRole('button', { name: 'show raw log' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('reads the transcript of its attempt only when the log is open', async () => {
    const user = userEvent.setup({ delay: null });
    render(<AgentLogPanel agent={agent} tools />, { wrapper });
    expect(getRunTranscript).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'show raw log' }));

    expect(await screen.findByText('reading the plan')).toBeInTheDocument();
    expect(getRunTranscript).toHaveBeenCalledWith('run-1', 'implement', { attempt: 'att-1' });
  });

  it('says the transcript was removed with the run’s old files, and has no log button without an attempt', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([]));
    const removed = render(<AgentLogPanel agent={{ ...agent, filesRemoved: true }} tools />, { wrapper });
    await user.click(screen.getByRole('button', { name: 'show raw log' }));
    expect(await screen.findByText(/full transcript was removed/)).toBeInTheDocument();
    removed.unmount();

    render(<AgentLogPanel agent={{ ...agent, attemptId: null }} tools />, { wrapper });
    expect(screen.queryByRole('button', { name: 'show raw log' })).toBeNull();
  });
});
