import { flakyLines } from './flaky-list';

function row(id: number, runKey: string, test: string) {
  return { id, runKey, test, createdAt: '2026-12-20T10:00:00.000Z' };
}

describe('flakyLines', () => {
  it('counts each test, names its runs once oldest first and keeps its newest record', () => {
    const lines = flakyLines([
      row(1, 'run-1', 'unit'),
      row(2, 'run-2', 'unit'),
      row(3, 'run-2', 'unit'),
      row(4, 'run-3', 'e2e'),
    ]);
    expect(lines).toEqual([
      { test: 'unit', count: 3, runs: ['run-1', 'run-2'], newestId: 3 },
      { test: 'e2e', count: 1, runs: ['run-3'], newestId: 4 },
    ]);
  });

  it('orders by how often a test was recorded, then by name', () => {
    const lines = flakyLines([row(1, 'run-1', 'b'), row(2, 'run-1', 'a'), row(3, 'run-2', 'c'), row(4, 'run-3', 'c')]);
    expect(lines.map((line) => line.test)).toEqual(['c', 'a', 'b']);
  });

  it('gives no line for no record', () => {
    expect(flakyLines([])).toEqual([]);
  });
});
