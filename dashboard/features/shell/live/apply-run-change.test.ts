import { describe, expect, it } from 'vitest';
import type { RunSummary } from '@contract/api';
import type { RunChange } from '@contract/views/run-list';
import { runSummary } from '../../../test/fixtures/fixtures';
import { applyRunChange, keepSubtaskRows } from './apply-run-change';

const COUNTS = { active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 };
const run = (key: string, day: number, overrides: Partial<RunSummary> = {}): RunSummary => ({
  ...runSummary(),
  key,
  name: key,
  title: key,
  createdAt: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
  ...overrides,
});
const change = (rows: RunSummary[], removed: string[] = []): RunChange => ({ rows, removed, counts: COUNTS });
const keys = (runs: RunSummary[]): string[] => runs.map((item) => item.key);
const active = { part: 'active' as const, q: '', next: null };
const done = { part: 'done' as const, q: '', next: null };
const finished = { state: 'done' as const, outcome: 'merged' as const, status: 'done' as const };

describe('applyRunChange', () => {
  it('replaces a held row', () => {
    const held = [run('a', 3), run('b', 2)];

    const result = applyRunChange({ runs: held, ...active }, change([run('b', 2, { title: 'new title' })]));

    expect(result.map((item) => item.title)).toEqual(['a', 'new title']);
  });

  it('adds a run that became active', () => {
    const held = [run('a', 3), run('c', 1)];

    const result = applyRunChange({ runs: held, ...active }, change([run('b', 2)]));

    expect(keys(result)).toEqual(['a', 'b', 'c']);
  });

  it('moves a run that became done out of Active and into a loaded Done page at its place', () => {
    const inActive = applyRunChange({ runs: [run('a', 3), run('b', 2)], ...active }, change([run('b', 2, finished)]));
    const inDone = applyRunChange(
      { runs: [run('x', 4, finished), run('y', 1, finished)], ...done, next: 'c1' },
      change([run('b', 2, finished)]),
    );

    expect(keys(inActive)).toEqual(['a']);
    expect(keys(inDone)).toEqual(['x', 'b', 'y']);
  });

  it('ignores a group older than the loaded range', () => {
    const held = [run('x', 4, finished), run('y', 3, finished)];
    const old = run('old', 1, finished);

    const paged = applyRunChange({ runs: held, ...done, next: 'c1' }, change([old]));
    const whole = applyRunChange({ runs: held, ...done }, change([old]));

    expect(keys(paged)).toEqual(['x', 'y']);
    expect(keys(whole)).toEqual(['x', 'y', 'old']);
  });

  it('keeps a held subtask with its top when the top changes', () => {
    const held = [run('p', 3), run('p-1', 3, { parentKey: 'p' })];

    const result = applyRunChange({ runs: held, ...active }, change([run('p', 3, { title: 'epic' })]));

    expect(result.map((item) => item.title)).toEqual(['epic', 'p-1']);
  });

  it('keeps a changed subtask row of an epic whose subtask rows are held, and drops one of an epic that has none held', () => {
    const held = [run('p', 3), run('p-1', 3, { parentKey: 'p' }), run('q', 2)];
    const sub = (key: string, parentKey: string) => run(key, 3, { parentKey });

    const result = applyRunChange(
      { runs: held, ...active },
      change([sub('p-1', 'p'), sub('p-2', 'p'), sub('q-1', 'q')]),
    );

    expect(keys(result)).toEqual(['p', 'p-1', 'p-2', 'q']);
  });

  it('drops removed keys', () => {
    const result = applyRunChange({ runs: [run('a', 3), run('b', 2)], ...active }, change([], ['a']));

    expect(keys(result)).toEqual(['b']);
  });

  it('keeps a held filtered view filtered', () => {
    const shop = { name: 'shop', task: 'task', milestone: null };
    const held = [
      run('a', 3, { ...finished, backlog: shop, endedAt: '2026-11-03T12:00:00.000Z' }),
      run('b', 2, { ...finished, backlog: shop, endedAt: '2026-11-02T12:00:00.000Z' }),
    ];
    const other = run('c', 4, { ...finished, backlog: { ...shop, name: 'blog' }, endedAt: '2026-11-04T12:00:00.000Z' });
    const mine = run('d', 1, { ...finished, backlog: shop, endedAt: '2026-11-01T12:00:00.000Z' });

    const byBacklog = applyRunChange(
      { runs: held, ...done, backlog: 'shop' },
      change([other, mine, run('b', 2, { ...finished, backlog: { ...shop, name: 'blog' } })]),
    );
    const byEnded = applyRunChange(
      { runs: held, ...done, ended: { from: '2026-11-02T00:00:00.000Z', to: null } },
      change([mine]),
    );

    expect(keys(byBacklog)).toEqual(['a', 'd']);
    expect(keys(byEnded)).toEqual(['a', 'b']);
  });

  it('keeps only the held outcome', () => {
    const merged = run('a', 3, { ...finished });
    const closed = run('b', 2, { ...finished, outcome: 'closed' as const });

    const result = applyRunChange({ runs: [merged], ...done, outcome: 'merged' }, change([closed]));

    expect(keys(result)).toEqual(['a']);
  });

  it('keeps the held subtask rows of the epics a new page still holds', () => {
    const held = [
      run('p', 3),
      run('p-1', 3, { parentKey: 'p' }),
      run('gone', 2),
      run('gone-1', 2, { parentKey: 'gone' }),
    ];

    expect(keys(keepSubtaskRows(held, [run('p', 3), run('n', 1)]))).toEqual(['p', 'n', 'p-1']);
  });
});
