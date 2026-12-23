import type { RunRow } from '../../../history/runs/reads/listed-runs';
import { epicTotal, epicUsd } from './epic-total';

const run = (fields: Partial<RunRow> = {}): RunRow =>
  ({
    status: 'waiting',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:10:00.000Z',
    spentUsd: 0,
    subtasksUsd: 0,
    ...fields,
  }) as RunRow;

describe('epicTotal', () => {
  it("takes the cost from the epic's own columns and reads none from its subtasks", () => {
    const parent = run({ spentUsd: 1, subtasksUsd: 2.5 });
    const children = [run({ spentUsd: 100 }), run({ spentUsd: 100 })];

    expect(epicTotal(parent, children, 0).epic?.usd).toBe(3.5);
  });

  it('gives nothing for a run with no subtasks', () => {
    expect(epicTotal(run({ spentUsd: 4 }), [], 0)).toEqual({});
  });

  it('runs the wall clock to now while a subtask runs, else to the latest update', () => {
    const parent = run();
    const now = Date.parse('2026-01-01T02:00:00.000Z');
    const running = [run({ status: 'running', updatedAt: '2026-01-01T00:30:00.000Z' })];
    expect(epicTotal(parent, running, now).epic?.durationMs).toBe(2 * 3_600_000);

    const settled = [run({ status: 'done', updatedAt: '2026-01-01T00:45:00.000Z' })];
    expect(epicTotal(parent, settled, now).epic?.durationMs).toBe(45 * 60_000);
  });
});

describe('epicUsd', () => {
  it("is the run's own spend when it has no subtasks, and adds their kept spend", () => {
    expect(epicUsd(run({ spentUsd: 2 }))).toBe(2);
    expect(epicUsd(run({ spentUsd: 2, subtasksUsd: 0.75 }))).toBe(2.75);
  });
});
