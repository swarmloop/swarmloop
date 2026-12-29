import { act, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CommandState, CommandView } from '@contract/commands/command';
import { receive, resetFakeSocket } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../use-live-bridge';
import { useTakenCommands } from './use-taken-commands';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getCommand: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const taken = (commandId: string) => ({
  taken: true as const,
  key: 'run-1',
  commandId,
  revision: 1,
  state: 'working' as const,
});

const ended = (commandId: string, state: CommandState, value: unknown, message?: string): CommandView => ({
  commandId,
  type: 'resume',
  state,
  value,
  error: message ? { message } : null,
});

/** Takes two commands, and writes each one's end as it settles. */
function Probe() {
  const { ended: wait } = useTakenCommands();
  const [lines, setLines] = useState<string[]>([]);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked) {
      return;
    }
    setAsked(true);
    wait(taken('c-1')).then(
      (value) => setLines((current) => [...current, `first ${JSON.stringify(value)}`]),
      (cause: Error) => setLines((current) => [...current, `first failed ${cause.message}`]),
    );
    wait(taken('c-2')).then(
      (value) => setLines((current) => [...current, `second ${JSON.stringify(value)}`]),
      (cause: Error) => setLines((current) => [...current, `second failed ${cause.message}`]),
    );
  }, [asked, wait]);
  return (
    <div>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

describe('useTakenCommands', () => {
  it('settles two taken commands in turn: the first with its value, the second with its error', async () => {
    resetFakeSocket();
    render(<Probe />, { wrapper: LiveBridgeProvider });

    act(() => receive('command', { commandId: 'c-2', part: { view: ended('c-2', 'failed', null, 'refused') } }));
    expect(await screen.findByText('second failed refused')).toBeInTheDocument();
    expect(screen.queryByText(/^first/)).not.toBeInTheDocument();

    act(() => receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'succeeded', { name: 'shop' }) } }));

    expect(await screen.findByText('first {"name":"shop"}')).toBeInTheDocument();
  });

  it('settles a taken command that a later command overtook with the plain reason, not its id', async () => {
    resetFakeSocket();
    render(<Probe />, { wrapper: LiveBridgeProvider });

    act(() => receive('command', { commandId: 'c-1', part: { view: ended('c-1', 'superseded', null) } }));
    act(() => receive('command', { commandId: 'c-2', part: { view: ended('c-2', 'succeeded', 'done') } }));

    expect(
      await screen.findByText('first failed it was overtaken by a later command and not carried out'),
    ).toBeInTheDocument();
    expect(await screen.findByText('second "done"')).toBeInTheDocument();
  });
});
