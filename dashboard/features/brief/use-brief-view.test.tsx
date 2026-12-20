import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RunBriefView } from '@contract/views/run-brief';
import { getBrief } from '../../lib/endpoints/endpoints';
import { emitted, receive } from '../../test/environment/fake-socket';
import { runBrief } from '../../test/fixtures/run-fixtures';
import { LiveBridgeProvider, useLiveActions } from '../shell';
import { useBriefView } from './use-brief-view';

vi.mock('../../lib/endpoints/endpoints', () => ({ getBrief: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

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

function Probe() {
  const { view, loading, error, retry } = useBriefView('run-1');
  return (
    <div>
      <p>{loading ? 'loading' : (view?.brief.text ?? 'none')}</p>
      {error ? <p>{error}</p> : null}
      <button onClick={retry}>retry</button>
    </div>
  );
}

const withText = (text: string): RunBriefView => {
  const view = runBrief('run-1');
  return { ...view, brief: { ...view.brief, text } };
};

describe('useBriefView', () => {
  it('reads the brief once when it mounts and starts the brief watch', async () => {
    vi.mocked(getBrief).mockResolvedValue(withText('first'));

    render(<Probe />, { wrapper: Wrapper });

    expect(await screen.findByText('first')).toBeInTheDocument();
    expect(getBrief).toHaveBeenCalledTimes(1);
    expect(getBrief).toHaveBeenCalledWith('run-1');
    expect(emitted).toHaveBeenCalledWith('brief', 'run-1');
  });

  it('applies the parts of its run and ignores those of another', async () => {
    vi.mocked(getBrief).mockResolvedValue(withText('first'));
    render(<Probe />, { wrapper: Wrapper });
    await screen.findByText('first');

    const other = withText('other run');
    act(() => receive('brief', { key: 'run-2', part: { view: other } }));
    expect(screen.queryByText('other run')).not.toBeInTheDocument();

    const brief = { ...other.brief, text: 'changed' };
    act(() => receive('brief', { key: 'run-1', part: { changed: { brief }, removed: [] } }));

    expect(await screen.findByText('changed')).toBeInTheDocument();
    expect(getBrief).toHaveBeenCalledTimes(1);
  });

  it('applies a part that came during the read to its answer', async () => {
    let finish: (view: RunBriefView) => void = () => undefined;
    vi.mocked(getBrief).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    render(<Probe />, { wrapper: Wrapper });

    const brief = { ...withText('x').brief, text: 'from the part' };
    act(() => receive('brief', { key: 'run-1', part: { changed: { brief }, removed: [] } }));
    await act(async () => finish(withText('read')));

    expect(await screen.findByText('from the part')).toBeInTheDocument();
  });

  it('takes the whole view that a reconnect brings in place of the held one, with no new read', async () => {
    vi.mocked(getBrief).mockResolvedValue(withText('first'));
    render(<Probe />, { wrapper: Wrapper });
    await screen.findByText('first');

    act(() => receive('disconnect'));
    act(() => receive('connect'));
    act(() => receive('brief', { key: 'run-1', part: { view: withText('after reconnect') } }));

    expect(await screen.findByText('after reconnect')).toBeInTheDocument();
    expect(getBrief).toHaveBeenCalledTimes(1);
  });

  it('shows the error of a failed read and reads again on retry', async () => {
    const user = userEvent.setup();
    vi.mocked(getBrief).mockRejectedValueOnce(new Error('brief is gone')).mockResolvedValue(withText('back'));
    render(<Probe />, { wrapper: Wrapper });
    expect(await screen.findByText('brief is gone')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'retry' }));

    expect(await screen.findByText('back')).toBeInTheDocument();
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2));
  });
});
