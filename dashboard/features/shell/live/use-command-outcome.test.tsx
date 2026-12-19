import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandView } from '@contract/commands/command';
import { getCommand } from '../../../lib/endpoints/endpoints';
import { receive, resetFakeSocket } from '../../../test/environment/fake-socket';
import { useCommandOutcome } from './use-command-outcome';
import { LiveBridgeProvider } from '../use-live-bridge';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getCommand: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const view = (state: CommandView['state']): CommandView => ({
  commandId: 'c1',
  type: 'create-repository',
  state,
  value: { name: 'demo' },
  error: null,
});

function Probe({ id }: { id: string | null }) {
  const outcome = useCommandOutcome(id);
  return <p>{outcome === null ? 'waiting' : `${outcome.state} ${JSON.stringify(outcome.value)}`}</p>;
}

beforeEach(() => {
  resetFakeSocket();
  vi.mocked(getCommand).mockReset();
});

describe('useCommandOutcome', () => {
  it('reads nothing without an id', () => {
    render(<Probe id={null} />, { wrapper: LiveBridgeProvider });

    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(getCommand).not.toHaveBeenCalled();
  });

  it('gives null while the command runs and its view once its part says it ended, with no read', () => {
    render(<Probe id="c1" />, { wrapper: LiveBridgeProvider });
    act(() => receive('command', { commandId: 'c1', part: { view: view('executing') } }));
    expect(screen.getByText('waiting')).toBeInTheDocument();

    act(() => receive('command', { commandId: 'c1', part: { view: view('succeeded') } }));

    expect(screen.getByText('succeeded {"name":"demo"}')).toBeInTheDocument();
    expect(getCommand).not.toHaveBeenCalled();
  });

  it('ignores the part of another command, and shows an end that came before the id was known', () => {
    const { rerender } = render(<Probe id={null} />, { wrapper: LiveBridgeProvider });
    act(() => receive('command', { commandId: 'c1', part: { view: view('failed') } }));
    act(() => receive('command', { commandId: 'c2', part: { view: { ...view('succeeded'), commandId: 'c2' } } }));
    expect(screen.getByText('waiting')).toBeInTheDocument();

    rerender(<Probe id="c1" />);

    expect(screen.getByText(/^failed/)).toBeInTheDocument();
    rerender(<Probe id="c3" />);
    expect(screen.getByText('waiting')).toBeInTheDocument();
  });

  it('reads once after a reconnect, and a failed read waits for the next one', async () => {
    vi.mocked(getCommand).mockRejectedValueOnce(new Error('offline'));
    render(<Probe id="c1" />, { wrapper: LiveBridgeProvider });
    act(() => receive('connect'));
    expect(getCommand).not.toHaveBeenCalled();

    act(() => receive('connect'));
    await waitFor(() => expect(getCommand).toHaveBeenCalledTimes(1));
    expect(screen.getByText('waiting')).toBeInTheDocument();

    vi.mocked(getCommand).mockResolvedValue(view('failed'));
    act(() => receive('connect'));

    expect(await screen.findByText(/^failed/)).toBeInTheDocument();
    expect(getCommand).toHaveBeenCalledTimes(2);
  });
});
