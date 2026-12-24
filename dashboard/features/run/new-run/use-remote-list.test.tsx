import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteListView } from '@contract/api';
import { remoteEntryKey } from '@contract/views/live';
import { listRemote, refreshRemote } from '../../../lib/endpoints/endpoints';
import { emitted, receive, resetFakeSocket } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../../shell';
import { useRemoteList } from './use-remote-list';

vi.mock('../../../lib/endpoints/endpoints', () => ({ listRemote: vi.fn(), refreshRemote: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const view = (extra: Partial<RemoteListView> = {}): RemoteListView => ({
  repositories: [],
  owners: [],
  reason: null,
  allowedNames: [],
  loading: false,
  error: null,
  ...extra,
});

function Probe() {
  const { remote, error, reload, refresh } = useRemoteList(true);
  return (
    <div>
      <p>{remote === null ? 'no list' : remote.loading ? 'loading' : `list ${remote.reason ?? 'ready'}`}</p>
      <p>{error === null ? 'no error' : `error ${error}`}</p>
      <p>rows: {remote?.repositories.map((row) => `${row.host}/${row.name}`).join(' ')}</p>
      <button onClick={reload}>reload</button>
      <button onClick={refresh}>refresh</button>
    </div>
  );
}

const show = () => render(<Probe />, { wrapper: LiveBridgeProvider });

beforeEach(() => {
  resetFakeSocket();
  emitted.mockClear();
  vi.mocked(listRemote).mockReset();
  vi.mocked(refreshRemote).mockReset();
});

describe('useRemoteList', () => {
  it('reads the list when it opens, and a failed read gives its error and keeps the last list', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRemote).mockResolvedValueOnce(view({ reason: 'first' }));
    show();
    expect(await screen.findByText('list first')).toBeInTheDocument();

    vi.mocked(listRemote).mockRejectedValueOnce(new Error('GitHub is down'));
    await user.click(screen.getByRole('button', { name: 'reload' }));

    expect(await screen.findByText('error GitHub is down')).toBeInTheDocument();
    expect(screen.getByText('list first')).toBeInTheDocument();
  });

  it('watches remote while open, applies each part with no read, and a command end triggers no read', async () => {
    vi.mocked(listRemote).mockResolvedValueOnce(view({ loading: true }));
    show();
    expect(await screen.findByText('loading')).toBeInTheDocument();
    expect(emitted).toHaveBeenCalledWith('remote', {});

    act(() => receive('remote', { part: { rest: { changed: { loading: false, reason: 'done' }, removed: [] } } }));
    expect(screen.getByText('list done')).toBeInTheDocument();
    act(() => receive('command', { commandId: 'c1', part: { view: { commandId: 'c1', state: 'succeeded' } } }));

    expect(listRemote).toHaveBeenCalledTimes(1);
  });

  it('applies a part that came during a read to that read answer', async () => {
    let answer: (v: RemoteListView) => void = () => undefined;
    vi.mocked(listRemote).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show();
    act(() => receive('remote', { part: { rest: { changed: { reason: 'newer' }, removed: [] } } }));
    expect(screen.getByText('no list')).toBeInTheDocument();

    await act(async () => answer(view({ loading: true })));

    expect(screen.getByText('loading')).toBeInTheDocument();
    act(() => receive('remote', { part: { rest: { changed: { loading: false }, removed: [] } } }));
    expect(screen.getByText('list newer')).toBeInTheDocument();
  });

  it('changes only the rows of the host a list part names', async () => {
    const entry = (host: string, name: string) => ({
      host,
      owner: 'acme',
      name,
      visibility: 'private' as const,
      defaultBranch: 'main',
      cloned: false,
    });
    const [one, two, three] = [entry('github', 'one'), entry('gitlab', 'two'), entry('github', 'three')];
    vi.mocked(listRemote).mockResolvedValueOnce(view({ repositories: [one, two] }));
    show();
    await screen.findByText('rows: github/one gitlab/two');

    act(() =>
      receive('remote', {
        part: {
          repositories: { changed: [three], removed: [], order: [one, three, two].map(remoteEntryKey) },
        },
      }),
    );

    expect(screen.getByText('rows: github/one github/three gitlab/two')).toBeInTheDocument();
  });

  it('stops the watch when it closes', () => {
    function Closing({ open }: { open: boolean }) {
      useRemoteList(open);
      return null;
    }
    vi.mocked(listRemote).mockResolvedValue(view());
    const { rerender } = render(<Closing open />, { wrapper: LiveBridgeProvider });
    rerender(<Closing open={false} />);

    expect(emitted).toHaveBeenLastCalledWith('remote', null);
    expect(listRemote).toHaveBeenCalledTimes(1);
  });

  it('drops the answer of an older read', async () => {
    const user = userEvent.setup({ delay: null });
    let older: (v: RemoteListView) => void = () => undefined;
    vi.mocked(listRemote).mockReturnValueOnce(new Promise((resolve) => (older = resolve)));
    show();
    vi.mocked(listRemote).mockResolvedValueOnce(view({ reason: 'newer' }));
    await user.click(screen.getByRole('button', { name: 'reload' }));
    await screen.findByText('list newer');

    await act(async () => older(view({ reason: 'older' })));

    expect(screen.getByText('list newer')).toBeInTheDocument();
  });

  it('reads again after a reconnect', async () => {
    vi.mocked(listRemote).mockResolvedValueOnce(view({ reason: 'first' }));
    show();
    act(() => receive('connect'));
    await screen.findByText('list first');

    vi.mocked(listRemote).mockResolvedValueOnce(view({ reason: 'second' }));
    act(() => receive('connect'));

    expect(await screen.findByText('list second')).toBeInTheDocument();
  });

  it('refresh clears the error and refreshes through refreshRemote', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRemote).mockRejectedValueOnce(new Error('GitHub is down'));
    show();
    await screen.findByText('error GitHub is down');

    vi.mocked(refreshRemote).mockResolvedValue(view({ loading: true }));
    await user.click(screen.getByRole('button', { name: 'refresh' }));

    expect(await screen.findByText('loading')).toBeInTheDocument();
    expect(screen.getByText('no error')).toBeInTheDocument();
    expect(refreshRemote).toHaveBeenCalledTimes(1);
  });
});
