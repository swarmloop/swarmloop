import type { RunSummary } from '../../../contract/api';
import { RunListChanges } from './changes';

function row(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return { title: '', name: '', state: 'working', createdAt: '2026-01-01T00:00:00Z', key, ...extra } as RunSummary;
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
    changes.apply([row('a')], ['b']);
    expect(changes.view().runs).toEqual([]);
  });

  it('keeps the given rows and drops the removed keys', () => {
    const changes = new RunListChanges();
    changes.reset(base);
    changes.apply([row('c', { state: 'done' }), row('d')], ['b']);
    expect(changes.view().runs.map((r) => [r.key, r.state])).toEqual([
      ['d', 'working'],
      ['c', 'done'],
      ['a', 'working'],
    ]);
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
