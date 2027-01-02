import { StepRow } from './step-row';

describe('StepRow', () => {
  it('counts a relaunch after a rebase by the failed launches alone, as it did before', () => {
    const row = new StepRow(1);
    expect(row.take('implement')).toBe(true);
    row.relaunch('implement', 1);
    expect(row.take('implement')).toBe(true);

    row.reset();
    expect(row.take('implement')).toBe(true);
    // The loop mark is new: the failed launches count again from 1.
    row.relaunch('implement', 1);
    expect(row.take('implement')).toBe(true);
  });

  it('blocks the turn after the most in a row, and another step opens a new count', () => {
    const row = new StepRow(2);
    expect([row.take('plan'), row.take('plan'), row.take('plan')]).toEqual([true, true, false]);
    expect(row.take('implement')).toBe(true);
  });
});
