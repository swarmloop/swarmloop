import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationView, PlanChatEntry } from '@contract/backlog/plan-chat';
import { getConversation } from '../../../lib/endpoints/endpoints';
import { emitted, receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider, useLiveActions } from '../../shell';
import { useConversation } from './use-conversation';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getConversation: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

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

const entry = (key: string): PlanChatEntry => ({
  key,
  role: 'person',
  text: key,
  at: '2026-11-15T07:11:43.444Z',
  state: 'taken',
});
const conversation = (keys: string[], replying = false): ConversationView => ({
  composer: 'plan',
  replying,
  entries: keys.map(entry),
  revisions: [],
  questions: [],
});

function Probe({ runKey = 'run-1' }: { runKey?: string }) {
  const { view, error, loading, retry } = useConversation(runKey);
  return (
    <div>
      <p>{loading ? 'loading' : `entries ${view?.entries.map((item) => item.key).join(',') ?? 'none'}`}</p>
      {view?.replying ? <p>replying</p> : null}
      {error ? <p>{error}</p> : null}
      <button onClick={retry}>Retry</button>
    </div>
  );
}

const watches = () => emitted.mock.calls.filter(([name]) => name === 'conversation').map(([, key]) => key);

describe('useConversation', () => {
  it('reads the conversation once, then starts its watch', async () => {
    vi.mocked(getConversation).mockResolvedValue(conversation(['a']));

    render(<Probe />, { wrapper: Wrapper });

    expect(await screen.findByText('entries a')).toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getConversation).toHaveBeenCalledWith('run-1');
    expect(watches().at(-1)).toBe('run-1');
  });

  it('applies a part that came during the read to its answer, and a part after it to the held view', async () => {
    let finish: (value: ConversationView) => void = () => undefined;
    vi.mocked(getConversation).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    render(<Probe />, { wrapper: Wrapper });
    expect(screen.getByText('loading')).toBeInTheDocument();

    act(() => receive('conversation', { key: 'run-1', part: { changed: { replying: true }, removed: [] } }));
    await act(async () => finish(conversation(['a'])));
    expect(await screen.findByText('replying')).toBeInTheDocument();

    const entries = ['a', 'b'].map(entry);
    act(() => receive('conversation', { key: 'run-1', part: { changed: { entries, replying: false }, removed: [] } }));

    expect(await screen.findByText('entries a,b')).toBeInTheDocument();
    expect(screen.queryByText('replying')).not.toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(1);
  });

  it('ignores the parts of another run', async () => {
    vi.mocked(getConversation).mockResolvedValue(conversation(['a']));
    render(<Probe />, { wrapper: Wrapper });
    await screen.findByText('entries a');

    act(() => receive('conversation', { key: 'run-2', part: { changed: { entries: [entry('x')] }, removed: [] } }));

    expect(screen.getByText('entries a')).toBeInTheDocument();
  });

  it('reads again after a reconnect and lets the whole view replace the held one', async () => {
    vi.mocked(getConversation).mockResolvedValueOnce(conversation(['a']));
    render(<Probe />, { wrapper: Wrapper });
    await screen.findByText('entries a');
    act(() => receive('connect'));
    await act(async () => {});
    expect(getConversation).toHaveBeenCalledTimes(1);

    vi.mocked(getConversation).mockResolvedValueOnce(conversation(['a', 'b']));
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await waitFor(() => expect(getConversation).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('entries a,b')).toBeInTheDocument();
    act(() => receive('conversation', { key: 'run-1', part: { view: conversation(['c']) } }));
    expect(await screen.findByText('entries c')).toBeInTheDocument();
  });

  it('shows why the read failed and reads again on retry', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getConversation).mockRejectedValueOnce(new Error('the server is down'));
    render(<Probe />, { wrapper: Wrapper });
    expect(await screen.findByText('the server is down')).toBeInTheDocument();

    vi.mocked(getConversation).mockResolvedValueOnce(conversation(['a']));
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('entries a')).toBeInTheDocument();
    expect(screen.queryByText('the server is down')).not.toBeInTheDocument();
  });

  it('stops its watch when it unmounts', async () => {
    vi.mocked(getConversation).mockResolvedValue(conversation(['a']));
    const { unmount } = render(<Probe />, { wrapper: Wrapper });
    await screen.findByText('entries a');

    unmount();

    expect(watches().at(-1)).toBeNull();
  });
});
