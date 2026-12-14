import type { RunSummary } from '../../../contract/api';
import { REASON } from '../../../contract/reasons/reason-words';
import type { StateReason } from '../../../contract/states/run-state';
import { filterRuns } from '../../../contract/views/run-list';
import { RunListCounts } from './counts';

function row(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return { title: '', name: '', state: 'working', key, ...extra } as RunSummary;
}

const planned: Partial<RunSummary> = {
  state: 'waiting',
  stateReason: { code: REASON.notStarted } as StateReason,
};

/** A list moved by changes, and the same list counted from scratch. */
function check(steps: Array<{ rows?: RunSummary[]; removed?: string[] }>): void {
  const counts = new RunListCounts();
  const held = new Map<string, RunSummary>();
  for (const { rows = [], removed = [] } of steps) {
    counts.move(rows, removed);
    for (const key of removed) held.delete(key);
    for (const next of rows) held.set(next.key, next);
    expect(counts.counts()).toEqual(filterRuns([...held.values()], '', 'all').counts);
  }
}

describe('RunListCounts', () => {
  const asks: Partial<RunSummary> = {
    state: 'waiting',
    stateReason: { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' },
  };

  it('moves a row between working and needs-you, and counts a held parent and its children once', () => {
    check([
      { rows: [row('a'), row('b', asks), row('c', { state: 'failed' })] },
      { rows: [row('a', asks), row('b')] },
      { rows: [row('b', { parentKey: 'a' })] },
      { rows: [row('a', { state: 'done' })] },
      { removed: ['c'] },
    ]);
  });

  it('counts needs-you and working apart', () => {
    const counts = new RunListCounts();
    counts.move([row('a'), row('b', asks)], []);
    expect(counts.counts()).toMatchObject({ active: 2, 'needs-you': 1, working: 1, all: 2 });
  });

  it('counts changed and new rows by their group', () => {
    check([
      { rows: [row('a'), row('b', { state: 'done' }), row('c', planned)] },
      { rows: [row('a', { state: 'done' }), row('d')] },
    ]);
  });

  it('counts a subtask under its parent only, in whatever order the rows arrive', () => {
    check([
      { rows: [row('s', { parentKey: 'p' })] },
      { rows: [row('p')] },
      { rows: [row('p', { state: 'done' })] },
      { rows: [row('s2', { parentKey: 'p', state: 'done' })] },
    ]);
  });

  it('counts a subtask whose parent was removed as its own group', () => {
    check([{ rows: [row('p'), row('s', { parentKey: 'p' })] }, { removed: ['p'] }, { rows: [row('p')] }]);
  });

  it('moves a row to done and drops removed rows', () => {
    check([
      { rows: [row('a'), row('b')] },
      { rows: [row('a', { state: 'done' })] },
      { removed: ['a', 'b'] },
      { removed: ['gone'] },
    ]);
  });
});
