import { at, finishedRun, MIN } from './eta.spec-helpers';
import { stepNumbers } from './step-numbers';

describe('stepNumbers', () => {
  it('gives an empty table for no history', () => {
    const table = stepNumbers([]);
    expect(table.plain).toEqual({ steps: {}, visits: {} });
    expect(table.subtask).toEqual({ steps: {}, visits: {} });
    expect(table.unstarted).toEqual({ part: null, task: null });
  });

  it('uses only the newest 50 runs that entered the step', () => {
    const old = Array.from({ length: 30 }, (_, i) =>
      finishedRun(i, { entries: [{ step: 'implement', startedAt: at(i - 100), finishedAt: at(i) }] }),
    );
    const fresh = Array.from({ length: 50 }, (_, i) => finishedRun(1000 + i));
    const table = stepNumbers([...old, ...fresh]);
    expect(table.plain.steps.implement).toEqual(Array(50).fill(30 * MIN));
    expect(table.unstarted.task).toBe(30 * MIN);
  });

  it('keeps the samples of a step sorted, the shortest first', () => {
    const runs = [90, 10, 20].map((spent, i) =>
      finishedRun(i, { entries: [{ step: 'checks', startedAt: at(i - spent), finishedAt: at(i) }] }),
    );
    expect(stepNumbers(runs).plain.steps.checks).toEqual([10 * MIN, 20 * MIN, 90 * MIN]);
  });

  it('leaves person and limit stretches out of the time', () => {
    const waits = [
      { from: at(-25), to: at(-20) },
      { from: at(-5), to: null },
    ];
    const table = stepNumbers([finishedRun(0, { waits })]);
    expect(table.plain.steps.implement).toEqual([20 * MIN]);
    expect(table.unstarted.task).toBe(20 * MIN);
  });

  it('samples a step entered twice from its first entry', () => {
    const entries = [
      { step: 'implement', startedAt: at(-10), finishedAt: at(0) },
      { step: 'implement', startedAt: at(-40), finishedAt: at(-30) },
    ];
    expect(stepNumbers([finishedRun(0, { entries })]).plain.steps.implement).toEqual([40 * MIN]);
  });

  it('takes the median working time of one visit of a step, waits left out', () => {
    const entries = [
      { step: 'checks', startedAt: at(-40), finishedAt: at(-30) },
      { step: 'checks', startedAt: at(-20), finishedAt: at(-5) },
      { step: 'checks', startedAt: at(-4), finishedAt: at(0) },
    ];
    const waits = [{ from: at(-18), to: at(-15) }];
    const table = stepNumbers([finishedRun(0, { entries, waits })]);
    expect(table.plain.visits.checks).toBe(10 * MIN);
  });

  it('keeps subtask numbers apart and ends them at the merge', () => {
    const task = finishedRun(0, { parentRunId: 'p', lastFinishedAt: at(50), mergedAt: at(-5) });
    const table = stepNumbers([task, finishedRun(0)]);
    expect(table.subtask.steps.implement).toEqual([25 * MIN]);
    expect(table.plain.steps.implement).toEqual([30 * MIN]);
    expect(table.epic.steps).toEqual({});
  });

  it('ends a run that merges through a queue at its merge, and any other run at its last finished step', () => {
    expect(stepNumbers([finishedRun(0, { mergedAt: at(-5) })]).plain.steps.implement).toEqual([25 * MIN]);
    expect(stepNumbers([finishedRun(0)]).plain.steps.implement).toEqual([30 * MIN]);
  });

  it('gives a subtask that never merged no end', () => {
    expect(stepNumbers([finishedRun(0, { parentRunId: 'p' })]).subtask.steps).toEqual({});
  });

  it('skips runs without an end', () => {
    expect(stepNumbers([finishedRun(0, { lastFinishedAt: null })]).plain.steps).toEqual({});
  });

  it('measures a whole run from its first entry, so a part created hours before it adds only its own time', () => {
    const part = { ...finishedRun(0, { parentRunId: 'p', mergedAt: at(0) }), createdAt: at(-300) };
    expect(stepNumbers([part]).unstarted.part).toBe(30 * MIN);
  });

  it('keeps the whole medians of parts apart and takes one for plain and epic runs together', () => {
    const plain = finishedRun(0, { entries: [{ step: 'implement', startedAt: at(-40), finishedAt: at(0) }] });
    const epic = finishedRun(-10, {
      epicAt: at(-100),
      entries: [{ step: 'implement-improve', startedAt: at(-30), finishedAt: at(-10) }],
    });
    const part = finishedRun(0, {
      parentRunId: 'p',
      mergedAt: at(0),
      entries: [{ step: 'implement', startedAt: at(-5), finishedAt: at(0) }],
    });
    expect(stepNumbers([plain, epic, part]).unstarted).toEqual({ part: 5 * MIN, task: 30 * MIN });
  });

  it('leaves a run with no entry out of the whole medians', () => {
    const empty = finishedRun(0, { entries: [] });
    const entered = finishedRun(0, { entries: [{ step: 'implement', startedAt: at(-20), finishedAt: at(0) }] });
    expect(stepNumbers([empty, entered]).unstarted.task).toBe(20 * MIN);
  });
});
