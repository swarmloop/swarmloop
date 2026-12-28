import { act, renderHook } from '@testing-library/react';
import { type ComponentProps, createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunsListProvider } from '../list-context';
import { queryOf, readView, useRunsView } from './view-words';

const view = (search: string) => readView(new URLSearchParams(search));

describe('readView and queryOf', () => {
  it('reads every word and asks the query with them', () => {
    const read = view('show=done&filter=login&backlog=shop&outcome=merged&ended=2026-03-01..2026-03-02&from=abc');

    expect(read).toEqual({
      part: 'done',
      q: 'login',
      backlog: 'shop',
      outcome: 'merged',
      ended: { from: '2026-03-01', to: '2026-03-02' },
      from: 'abc',
    });
    expect(queryOf(read)).toEqual({
      part: 'done',
      q: 'login',
      cursor: 'abc',
      backlog: 'shop',
      outcome: 'merged',
      ended: { from: new Date(2026, 2, 1).toISOString(), to: new Date(2026, 2, 2, 23, 59, 59, 999).toISOString() },
    });
  });

  it('is the plain active view without words and sends no empty filter', () => {
    expect(queryOf(view(''))).toEqual({ part: 'active', q: '' });
  });

  it('turns an open side of the ended range into a null side', () => {
    expect(queryOf(view('ended=2026-03-01..')).ended).toEqual({ from: new Date(2026, 2, 1).toISOString(), to: null });
    expect(queryOf(view('ended=..2026-03-05')).ended).toEqual({
      from: null,
      to: new Date(2026, 2, 5, 23, 59, 59, 999).toISOString(),
    });
  });

  it.each(['soon', '2026-03-01', '2026-13-01..', '2026-02-30..2026-03-01', '..', '2026-03-01..x'])(
    'ignores the bad ended word %s',
    (word) => {
      expect(queryOf(view(`ended=${word}`)).ended).toBeUndefined();
    },
  );

  it('ignores an unknown outcome and reads an unknown part as active', () => {
    const read = queryOf(view('outcome=great&show=nowhere'));

    expect(read).toEqual({ part: 'active', q: '' });
  });
});

describe('useRunsView', () => {
  const showList = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(RunsListProvider, {
      value: { showList } as unknown as ComponentProps<typeof RunsListProvider>['value'],
      children,
    });

  beforeEach(() => {
    showList.mockClear();
    window.history.pushState(null, '', '/runs?show=done&from=c1');
  });

  it('shows the list for the words, and again after each change', () => {
    const { result } = renderHook(() => useRunsView(), { wrapper });
    expect(showList).toHaveBeenLastCalledWith('done', '', {}, 'c1');

    act(() => result.current.change({ outcome: 'failed' }));

    expect(showList).toHaveBeenLastCalledWith('done', '', { outcome: 'failed' }, undefined);
  });

  it('gives the list back to the active view when the page is left', () => {
    const { unmount } = renderHook(() => useRunsView(), { wrapper });

    unmount();

    expect(showList).toHaveBeenLastCalledWith('active', '');
  });

  it('writes a change as one history entry and clears from, unless the change moves from', () => {
    const { result } = renderHook(() => useRunsView(), { wrapper });
    const before = window.history.length;

    act(() => result.current.change({ show: 'all' }));
    expect(window.location.search).toBe('?show=all');
    expect(window.history.length).toBe(before + 1);

    act(() => result.current.change({ from: 'c2' }));
    expect(window.location.search).toBe('?show=all&from=c2');
    expect(result.current.view.from).toBe('c2');
  });

  it('drops the `in` word when the backlog filter changes to a name or to All', () => {
    window.history.pushState(null, '', '/runs?in=shop&backlog=shop');
    const { result } = renderHook(() => useRunsView(), { wrapper });

    act(() => result.current.change({ backlog: 'billing' }));
    expect(window.location.search).toBe('?backlog=billing');

    window.history.pushState(null, '', '/runs?in=shop&backlog=shop');
    act(() => result.current.change({ backlog: null }));
    expect(window.location.search).toBe('');
  });

  it('keeps the `in` word when another filter changes', () => {
    window.history.pushState(null, '', '/runs?in=shop&backlog=shop');
    const { result } = renderHook(() => useRunsView(), { wrapper });

    act(() => result.current.change({ outcome: 'failed' }));

    expect(window.location.search).toBe('?in=shop&backlog=shop&outcome=failed');
  });

  it('removes a word written as null', () => {
    window.history.pushState(null, '', '/runs?show=done&filter=a');
    const { result } = renderHook(() => useRunsView(), { wrapper });

    act(() => result.current.change({ filter: null }));

    expect(window.location.search).toBe('?show=done');
  });
});
