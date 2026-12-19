import { STEPS } from '../../../contract/steps/steps';
import { runRow } from './run-rows.spec-helpers';
import { workingNowOf } from './working-now';

const none = (): number => 0;

describe('workingNowOf', () => {
  it('lists every running run, newest first, and counts them', () => {
    const runs = ['a', 'b', 'c', 'd'].map((key, index) =>
      runRow(key, { createdAt: `2026-11-30T0${index}:00:00.000Z` }),
    );
    const working = workingNowOf(runs, none);
    expect(working.runs.map(({ key }) => key)).toEqual(['d', 'c', 'b', 'a']);
    expect(working.count).toBe(4);
  });

  it('gives each run the slug of its backlog task, null without one, and its start', () => {
    const runs = [
      runRow('a', {
        createdAt: '2026-12-01T08:00:00.000Z',
        backlog: { name: 'inshop', milestone: 1, task: 'sync-stages' },
      }),
      runRow('b', { createdAt: '2026-12-01T07:00:00.000Z', backlog: undefined }),
    ];
    expect(workingNowOf(runs, none).runs.map(({ key, slug, startedAt }) => [key, slug, startedAt])).toEqual([
      ['a', 'sync-stages', '2026-12-01T08:00:00.000Z'],
      ['b', null, '2026-12-01T07:00:00.000Z'],
    ]);
  });

  it('gives no run and the count 0 when nothing runs', () => {
    expect(workingNowOf([runRow('stopped', { state: 'stopped' })], none)).toEqual({ runs: [], count: 0 });
  });

  it('leaves out the runs that do not run', () => {
    const runs = [runRow('stopped', { state: 'stopped' }), runRow('sub', { parentKey: 'a' }), runRow('a')];
    expect(workingNowOf(runs, none)).toMatchObject({ runs: [{ key: 'a' }], count: 1 });
  });

  it('gives a task its step ids and the index of its current step', () => {
    const [task] = workingNowOf([runRow('a', { currentStep: 'checks', usd: 2.5 })], none).runs;
    expect(task).toMatchObject({ title: 'Title a', usd: 2.5, subtasks: null });
    expect(task.steps?.names).toEqual([...STEPS]);
    expect(task.steps?.current).toBe(STEPS.indexOf('checks'));
  });

  it('gives an epic its subtask counts, skipped ones left out, and its whole cost', () => {
    const epic = runRow('e', {
      usd: 1,
      epic: { usd: 6, durationMs: 0 },
      taskCounts: { merged: 2, running: 1, green: 1, pending: 1, waiting: 1, skipped: 3 },
    });
    expect(workingNowOf([epic], none).runs).toEqual([
      {
        key: 'e',
        title: 'Title e',
        slug: null,
        startedAt: '2026-11-30T08:00:00.000Z',
        usd: 6,
        sentBack: 0,
        steps: null,
        subtasks: { merged: 2, running: 2, waiting: 2, total: 6 },
      },
    ]);
  });

  it('carries the returns kept for each run', () => {
    const working = workingNowOf([runRow('a'), runRow('b', { createdAt: '2026-12-01T08:00:00.000Z' })], (key) =>
      key === 'a' ? 3 : 0,
    );
    expect(working.runs.map(({ key, sentBack }) => [key, sentBack])).toEqual([
      ['b', 0],
      ['a', 3],
    ]);
  });
});
