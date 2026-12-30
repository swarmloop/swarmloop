import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { runSummary } from '../../test/fixtures/fixtures';
import { useRunHandover } from './use-run-handover';

const live = vi.hoisted(() => ({ flow: null as Partial<RunSummary> | null, runs: [] as RunSummary[] }));
const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('../shell', () => ({
  backlogHref: (path: string, backlog: string) => `/backlogs/${backlog}${path}`,
  useActiveList: () => ({ runs: live.runs, loaded: true }),
  useLiveBridge: (select: (snapshot: { flow: Partial<RunSummary> | null }) => unknown) => select({ flow: live.flow }),
  useSelectedBacklog: () => ({ name: 'swarmloop' }),
}));

const SELECTED = 'run-1';
const BACKLOG = { name: 'swarmloop', milestone: 1 };

function listed(key: string): RunSummary {
  return { ...runSummary(), key, title: key, backlog: BACKLOG };
}

/** Renders the handover for the open run, with `flow` as its live state, and returns the open mock and a way to change the state. */
function renderHandover(flow: Partial<RunSummary>) {
  const open = vi.fn();
  const { rerender } = renderHook(
    (props: { flow: Partial<RunSummary> }) => {
      live.flow = props.flow;
      useRunHandover({ selected: SELECTED, open });
    },
    { initialProps: { flow } },
  );
  return { open, moveTo: (next: Partial<RunSummary>) => rerender({ flow: next }) };
}

const working = { key: SELECTED, state: 'working' as const, stateReason: null };
const readyToMerge = {
  key: SELECTED,
  state: 'waiting' as const,
  stateReason: { code: 'READY_TO_MERGE', message: 'Ready to merge', on: 'merge' as const },
};
const merged = { key: SELECTED, state: 'done' as const, stateReason: null, outcome: 'merged' as const };

beforeEach(() => {
  push.mockClear();
  live.runs = [listed(SELECTED), listed('run-2'), listed('run-3')];
});

describe('useRunHandover', () => {
  it('keeps the open run while it works and while it waits on its watched merge', () => {
    const { open, moveTo } = renderHandover(working);
    moveTo(readyToMerge);

    expect(open).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('opens the first other run of the list when the open run merges', () => {
    const { open, moveTo } = renderHandover(working);
    moveTo(readyToMerge);
    moveTo(merged);

    expect(open).toHaveBeenCalledWith('run-2');
    expect(push).not.toHaveBeenCalled();
  });

  it('goes to the Overview of the backlog when no other run is listed', () => {
    live.runs = [listed(SELECTED)];
    const { open, moveTo } = renderHandover(working);
    moveTo(readyToMerge);
    moveTo(merged);

    expect(open).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/backlogs/swarmloop/');
  });

  it('keeps a failed run open', () => {
    const { open, moveTo } = renderHandover(working);
    moveTo({ key: SELECTED, state: 'failed', stateReason: { code: 'CHECK_FAILED', message: 'Checks failed' } });

    expect(open).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});
