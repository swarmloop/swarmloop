import type { RunSummary } from '../../contract/api';
import { filterRuns } from '../../contract/views/run-list';
import { RunListChanges } from './run-list-changes';

function row(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return { title: '', name: '', state: 'running', createdAt: '2026-01-01T00:00:00Z', key, ...extra } as RunSummary;
}

describe('RunListChanges', () => {
  const base = { runs: [row('a'), row('b', { parentKey: 'a' }), row('c')] };

  it('has no baseline until a view is kept', () => {
    const changes = new RunListChanges();
    expect(changes.hasBaseline()).toBe(false);
    changes.reset(base);
    expect(changes.hasBaseline()).toBe(true);
  });

  it('keeps and returns nothing before a baseline', () => {
    const changes = new RunListChanges();
    expect(changes.apply([row('a')], ['b'])).toBeUndefined();
    expect(changes.view().runs).toEqual([]);
  });

  it('returns the given rows and the removed keys with the counts of the kept rows', () => {
    const changes = new RunListChanges();
    changes.reset(base);
    const done = row('c', { state: 'done' });
    const change = changes.apply([done, row('d')], ['b']);
    expect(change?.rows.map((r) => r.key)).toEqual(['c', 'd']);
    expect(change?.removed).toEqual(['b']);
    expect(change?.counts).toEqual(filterRuns(changes.view().runs, '', 'all').counts);
    expect(change?.counts).toEqual({ active: 2, done: 1, planned: 0, all: 3 });
  });

  it('gives the kept rows newest first and without the removed rows', () => {
    const changes = new RunListChanges();
    changes.reset({
      runs: [row('a', { createdAt: '2026-01-01T00:00:00Z' }), row('b', { createdAt: '2026-01-03T00:00:00Z' })],
    });
    changes.apply([row('c', { createdAt: '2026-01-02T00:00:00Z' })], ['a']);
    expect(changes.view().runs.map((r) => r.key)).toEqual(['b', 'c']);
  });
});
