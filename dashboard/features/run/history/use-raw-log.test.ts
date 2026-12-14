import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunTranscript } from '../../../lib/endpoints/endpoints';
import { receive } from '../../../test/environment/fake-socket';
import { transcriptMessage, transcriptPage } from '../../../test/fixtures/fixtures';
import { LiveBridgeProvider, useLiveActions } from '../../shell';
import { useRawLog } from './use-raw-log';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getRunTranscript: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  useLiveActions().watchRun('run-1');
  return children;
}

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(LiveBridgeProvider, null, createElement(Wrapper, null, children));

const texts = (messages: { text: string }[] | null) => messages?.map((message) => message.text);

beforeEach(() => vi.mocked(getRunTranscript).mockReset());
afterEach(cleanup);

describe('useRawLog', () => {
  it('opens on the last page and loads the earlier one, before the lowest seq held, until none is left', async () => {
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(3, 'three'), transcriptMessage(4, 'four')], 3))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one'), transcriptMessage(2, 'two')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });

    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three', 'four']));
    expect(getRunTranscript).toHaveBeenLastCalledWith('run-1', 'implement', { attempt: 'a-1' });
    expect(result.current.hasEarlier).toBe(true);

    act(() => result.current.loadEarlier());
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one', 'two', 'three', 'four']));
    expect(getRunTranscript).toHaveBeenLastCalledWith('run-1', 'implement', { attempt: 'a-1', before: 3 });
    expect(result.current.hasEarlier).toBe(false);

    act(() => result.current.loadEarlier());
    expect(getRunTranscript).toHaveBeenCalledTimes(2);
  });

  it('adds a pushed block with one read after the last seq, and reads no earlier page', async () => {
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(3, 'three')], 3))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(4, 'four')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three']));

    act(() => receive('events', { key: 'run-1', step: 'implement', seq: 4 }));

    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three', 'four']));
    expect(vi.mocked(getRunTranscript).mock.calls.slice(1)).toEqual([
      ['run-1', 'implement', { attempt: 'a-1', after: 3, limit: 500 }],
    ]);
    expect(result.current.hasEarlier).toBe(true);
  });

  it('ignores a push of another step, and reads nothing without an attempt', async () => {
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'one')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

    act(() => receive('events', { key: 'run-1', step: 'commit', seq: 2 }));
    await act(async () => {});
    expect(getRunTranscript).toHaveBeenCalledTimes(1);

    const idle = renderHook(() => useRawLog('run-1', 'implement', null), { wrapper });
    expect(idle.result.current.messages).toBeNull();
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
  });

  it('reads after the last seq again after a reconnect, and nothing extra on the first connect', async () => {
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one')]))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(2, 'two')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

    act(() => receive('connect'));
    await act(async () => {});
    expect(getRunTranscript).toHaveBeenCalledTimes(1);

    act(() => receive('disconnect'));
    act(() => receive('connect'));
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one', 'two']));
    expect(getRunTranscript).toHaveBeenLastCalledWith('run-1', 'implement', { attempt: 'a-1', after: 1, limit: 500 });
  });

  it('keeps reading after the last seq while a read comes back full', async () => {
    const full = Array.from({ length: 500 }, (_, index) => transcriptMessage(index + 2, `m${index + 2}`));
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one')]))
      .mockResolvedValueOnce(transcriptPage(full))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(502, 'last')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

    act(() => receive('events', { key: 'run-1', step: 'implement', seq: 502 }));

    await waitFor(() => expect(texts(result.current.messages)?.at(-1)).toBe('last'));
    expect(texts(result.current.messages)).toHaveLength(502);
    expect(
      vi
        .mocked(getRunTranscript)
        .mock.calls.slice(1)
        .map((call) => call[2]?.after),
    ).toEqual([1, 501]);
  });

  it('polls every 3 s while the step runs with the socket down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(getRunTranscript)
        .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one')]))
        .mockResolvedValueOnce(transcriptPage([transcriptMessage(2, 'two')]));
      const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1', true), { wrapper });
      await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      await waitFor(() => expect(texts(result.current.messages)).toEqual(['one', 'two']));
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an empty log, not a loading one, when the first read fails', async () => {
    vi.mocked(getRunTranscript).mockRejectedValueOnce(new Error('gone'));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });

    await waitFor(() => expect(result.current.messages).toEqual([]));
    expect(result.current.hasEarlier).toBe(false);
  });
});
