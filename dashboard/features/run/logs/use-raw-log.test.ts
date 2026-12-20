import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunTranscript } from '../../../lib/endpoints/endpoints';
import { emitted, receive } from '../../../test/environment/fake-socket';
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

beforeEach(() => {
  vi.mocked(getRunTranscript).mockReset();
  emitted.mockClear();
});

const ATTEMPT = { key: 'run-1', step: 'implement', attempt: 'a-1' };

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

  it('watches the transcript of its attempt while it runs, and stops when it does not', async () => {
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'one')]));
    const view = renderHook(({ running }) => useRawLog('run-1', 'implement', 'a-1', running), {
      wrapper,
      initialProps: { running: true },
    });
    await waitFor(() => expect(texts(view.result.current.messages)).toEqual(['one']));
    expect(emitted).toHaveBeenCalledWith('transcript', ATTEMPT);

    view.rerender({ running: false });
    expect(emitted).toHaveBeenLastCalledWith('transcript', null);
  });

  it('reads once after the last seq when the attempt stops running, for the blocks that come after the watch ended', async () => {
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one')]))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(2, 'two')]));
    const view = renderHook(({ running }) => useRawLog('run-1', 'implement', 'a-1', running), {
      wrapper,
      initialProps: { running: true },
    });
    await waitFor(() => expect(texts(view.result.current.messages)).toEqual(['one']));

    view.rerender({ running: false });

    await waitFor(() => expect(texts(view.result.current.messages)).toEqual(['one', 'two']));
    expect(getRunTranscript).toHaveBeenLastCalledWith('run-1', 'implement', { attempt: 'a-1', after: 1, limit: 500 });
    expect(getRunTranscript).toHaveBeenCalledTimes(2);
  });

  it('watches nothing for an attempt that is not running', async () => {
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'one')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));
    expect(emitted).not.toHaveBeenCalledWith('transcript', expect.objectContaining({ attempt: 'a-1' }));
  });

  it('adds the blocks of an appended part with no request, and keeps earlier pages when a whole part comes', async () => {
    vi.mocked(getRunTranscript).mockResolvedValueOnce(transcriptPage([transcriptMessage(3, 'three')], 3));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1', true), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three']));

    act(() => receive('transcript', { ...ATTEMPT, part: { appended: [transcriptMessage(4, 'four')] } }));
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three', 'four']));

    act(() =>
      receive('transcript', {
        ...ATTEMPT,
        part: { items: [transcriptMessage(3, 'three'), transcriptMessage(4, 'four'), transcriptMessage(5, 'five')] },
      }),
    );
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['three', 'four', 'five']));
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
    expect(result.current.hasEarlier).toBe(true);
  });

  it('ignores a part of another attempt, step or run', async () => {
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'one')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1', true), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

    const appended = { appended: [transcriptMessage(2, 'two')] };
    act(() => receive('transcript', { ...ATTEMPT, attempt: 'a-2', part: appended }));
    act(() => receive('transcript', { ...ATTEMPT, step: 'commit', part: appended }));
    act(() => receive('transcript', { ...ATTEMPT, key: 'run-2', part: appended }));
    await act(async () => {});

    expect(texts(result.current.messages)).toEqual(['one']);
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
  });

  it('reads nothing without an attempt', () => {
    const idle = renderHook(() => useRawLog('run-1', 'implement', null, true), { wrapper });
    expect(idle.result.current.messages).toBeNull();
    expect(getRunTranscript).not.toHaveBeenCalled();
    expect(emitted).not.toHaveBeenCalledWith('transcript', expect.anything());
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

  it('keeps reading after the last seq after a reconnect while a read comes back full', async () => {
    const full = Array.from({ length: 500 }, (_, index) => transcriptMessage(index + 2, `m${index + 2}`));
    vi.mocked(getRunTranscript)
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'one')]))
      .mockResolvedValueOnce(transcriptPage(full))
      .mockResolvedValueOnce(transcriptPage([transcriptMessage(502, 'last')]));
    const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1'), { wrapper });
    await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

    act(() => receive('connect'));
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await waitFor(() => expect(texts(result.current.messages)?.at(-1)).toBe('last'));
    expect(texts(result.current.messages)).toHaveLength(502);
    expect(
      vi
        .mocked(getRunTranscript)
        .mock.calls.slice(1)
        .map((call) => call[2]?.after),
    ).toEqual([1, 501]);
  });

  it('makes no read while the socket is down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'one')]));
      const { result } = renderHook(() => useRawLog('run-1', 'implement', 'a-1', true), { wrapper });
      await waitFor(() => expect(texts(result.current.messages)).toEqual(['one']));

      act(() => receive('disconnect'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });

      expect(getRunTranscript).toHaveBeenCalledTimes(1);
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
