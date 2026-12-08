import { describe, expect, it } from 'vitest';
import type { RunSummary } from '@contract/api';
import { READY_TO_MERGE, runSummary } from '../../test/fixtures/fixtures';
import { nextActiveKey, workIsOver } from './next-active';

describe('workIsOver', () => {
  it.each(['done', 'failed', 'stopped'] as const)('is true for %s', (state) => {
    expect(workIsOver(state, null)).toBe(true);
  });

  it('is false while the run works', () => {
    expect(workIsOver('working', null)).toBe(false);
  });

  it('is true for a run that waits only on its merge', () => {
    expect(workIsOver('waiting', READY_TO_MERGE)).toBe(true);
  });

  it('is false for a run that waits on a person', () => {
    expect(workIsOver('waiting', { code: 'NEEDS_ANSWERS', message: 'Needs answers', on: 'person' })).toBe(false);
  });
});

describe('nextActiveKey', () => {
  const now = Date.parse('2026-03-10T12:00:00.000Z');
  const run = (key: string, updatedAt: string, parentKey?: string): RunSummary => ({
    ...runSummary(),
    key,
    updatedAt,
    ...(parentKey === undefined ? {} : { parentKey }),
  });

  it('takes the run of the newest day, not the first row', () => {
    const rows = [run('old', '2026-03-05T10:00:00.000Z'), run('new', '2026-03-10T09:00:00.000Z')];

    expect(nextActiveKey(rows, now, 'other')).toBe('new');
  });

  it('skips the finished run at the top', () => {
    const rows = [run('a', '2026-03-10T11:00:00.000Z'), run('b', '2026-03-10T10:00:00.000Z')];

    expect(nextActiveKey(rows, now, 'a')).toBe('b');
  });

  it('goes on to an older day when the newest day holds only the finished run', () => {
    const rows = [run('a', '2026-03-10T11:00:00.000Z'), run('b', '2026-03-05T10:00:00.000Z')];

    expect(nextActiveKey(rows, now, 'a')).toBe('b');
  });

  it('gives the epic, not its subtask', () => {
    const rows = [run('e-1-A', '2026-03-10T11:00:00.000Z', 'e-1'), run('e-1', '2026-03-10T10:00:00.000Z')];

    expect(nextActiveKey(rows, now, 'other')).toBe('e-1');
  });

  it('gives null when the finished run is the only one', () => {
    expect(nextActiveKey([run('a', '2026-03-10T11:00:00.000Z')], now, 'a')).toBeNull();
  });

  it('gives null for no rows', () => {
    expect(nextActiveKey([], now, 'a')).toBeNull();
  });
});
