import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandView } from '@contract/commands/command';
import { ApiError } from '../../../lib/api';
import { getCommand } from '../../../lib/endpoints/endpoints';
import { receive, resetFakeSocket } from '../../../test/environment/fake-socket';
import { keepViews, useCommandViews } from './use-command-outcome';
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
  const views = useCommandViews(id === null ? [] : [id]);
  const outcome = views.find((item) => item.commandId === id);
  return <p>{outcome ? `${outcome.state} ${JSON.stringify(outcome.value)}` : 'waiting'}</p>;
}

function QueuedProbe({ ids }: { ids: string[] }) {
  useCommandViews(ids);
  return <p>watching</p>;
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

  it('reads the watched id and each queued id once after a reconnect', async () => {
    vi.mocked(getCommand).mockImplementation(async (id: string) => ({ ...view('succeeded'), commandId: id }));
    render(<QueuedProbe ids={['c1', 'c2']} />, { wrapper: LiveBridgeProvider });

    act(() => receive('connect'));
    act(() => receive('connect'));

    await waitFor(() => expect(getCommand).toHaveBeenCalledTimes(2));
    expect(vi.mocked(getCommand).mock.calls).toEqual([['c1'], ['c2']]);
  });

  it('ends a command whose read is not found after a reconnect, as a remove that succeeded', async () => {
    vi.mocked(getCommand).mockRejectedValue(new ApiError(404, 'command is gone'));
    render(<Probe id="c1" />, { wrapper: LiveBridgeProvider });

    act(() => receive('connect'));
    act(() => receive('connect'));

    expect(await screen.findByText('succeeded null')).toBeInTheDocument();
  });
});

describe('keepViews', () => {
  const ended = (commandId: string): CommandView => ({ ...view('succeeded'), commandId });

  it('keeps the view of a watched id, and only the newest twenty of the ends nobody watches', () => {
    let held: CommandView[] = keepViews([], ended('watched'), ['watched']);
    for (let n = 0; n < 25; n += 1) {
      held = keepViews(held, ended(`other-${n}`), ['watched']);
    }

    const ids = held.map((item) => item.commandId);
    expect(ids).toContain('watched');
    expect(ids).toContain('other-24');
    expect(ids).not.toContain('other-0');
    expect(held).toHaveLength(21);
  });
});
