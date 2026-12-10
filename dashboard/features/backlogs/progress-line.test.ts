import { describe, expect, it } from 'vitest';
import { backlogView, summaryOf } from '../../test/fixtures/backlog-fixtures';
import { progressLine } from './progress-line';

const active = { number: 3, settled: 2, total: 3, usd: 0, etaMs: null };

describe('progressLine', () => {
  it('reads the settled tasks of the active milestone over all its tasks', () => {
    expect(progressLine({ ...summaryOf(backlogView()), active })).toBe('M3 · 2/3');
  });

  it('reads all done when every task is settled', () => {
    expect(progressLine({ ...summaryOf(backlogView()), active: { ...active, total: 2 } })).toBe('M3 · 2/2');
  });

  it('gives no line when no milestone is active', () => {
    expect(progressLine({ ...summaryOf(backlogView()), active: null })).toBe('');
  });
});
