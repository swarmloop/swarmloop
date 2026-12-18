import type { RunSummary } from '../../../contract/api';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import { TAKES_LONGER, WAITS_FOR_YOU } from '../../../contract/views/eta';
import { runningNow } from './running-now';

function row(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    key,
    name: key,
    title: `Title ${key}`,
    status: 'working',
    currentStep: 'implement',
    createdAt: '2026-11-30T08:00:00.000Z',
    updatedAt: '2026-11-30T08:00:00.000Z',
    stepStartedAt: null,
    durationMs: 0,
    usd: 1,
    state: 'working',
    stateReason: null,
    outcome: null,
    ...extra,
  };
}

const epicWaiting = {
  state: 'waiting' as const,
  stateReason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: '1 running' },
};

describe('runningNow', () => {
  it('keeps working runs and runs that wait for subtasks, and leaves out subtasks, stopped and planned runs', () => {
    const rows = [
      row('a'),
      row('b', epicWaiting),
      row('c', { state: 'waiting', stateReason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'w' } }),
      row('sub', { parentKey: 'b', taskId: 't1' }),
      row('stopped', { state: 'stopped' }),
      row('planned', { state: 'waiting', stateReason: { code: REASON.notStarted, message: 'later' } }),
    ];
    expect(
      runningNow(rows)
        .runs.map((run) => run.key)
        .sort(),
    ).toEqual(['a', 'b', 'c']);
  });

  it('shows the newest three, ties by key, and counts the rest', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((key, index) =>
      row(key, { createdAt: `2026-11-30T0${index < 3 ? index : 3}:00:00.000Z` }),
    );
    const result = runningNow(rows);
    expect(result.runs.map((run) => run.key)).toEqual(['d', 'e', 'c']);
    expect(result.more).toBe(2);
  });

  it('describes a task with its start, estimate and spend', () => {
    const [run] = runningNow([row('a', { eta: { leftMs: 5, doneAt: '2026-11-30T09:00:00.000Z' }, usd: 2.5 })]).runs;
    expect(run).toMatchObject({
      kind: 'task',
      taskCount: 0,
      startedAt: '2026-11-30T08:00:00.000Z',
      etaAt: '2026-11-30T09:00:00.000Z',
      usd: 2.5,
      ownUsd: 0,
      tasks: [],
    });
  });

  it('tells a run and a task that take longer than usual apart from one that waits for a person', () => {
    const rows = [
      row('epic', { ...epicWaiting, eta: TAKES_LONGER }),
      row('s1', { parentKey: 'epic', taskId: 't1', eta: TAKES_LONGER }),
      row('s2', { parentKey: 'epic', taskId: 't2', eta: WAITS_FOR_YOU }),
    ];
    const [run] = runningNow(rows).runs;
    expect(run).toMatchObject({ etaAt: null, takesLonger: true });
    expect(run.tasks.map((task) => [task.key, task.etaAt, task.takesLonger])).toEqual([
      ['s1', null, true],
      ['s2', null, false],
    ]);
  });

  it('describes an epic with its totals, its own spend and its tasks with their words', () => {
    const waitsFor = { code: REASON.waitsForMain, message: 'w', on: 'run' as const, task: 't1' };
    const rows = [
      row('epic', { ...epicWaiting, usd: 0.5, epic: { usd: 9, durationMs: 1 } }),
      row('s1', { parentKey: 'epic', taskId: 't1', usd: 3, currentStep: 'code-review' }),
      row('s2', { parentKey: 'epic', taskId: 't2', state: 'waiting', stateReason: waitsFor }),
      row('s3', { parentKey: 'epic', taskId: 't3', currentStep: 'checks' }),
      row('s4', {
        parentKey: 'epic',
        taskId: 't4',
        currentStep: 'pipeline',
        eta: { leftMs: 1, doneAt: '2026-11-30T10:00:00.000Z' },
      }),
      row('s5', { parentKey: 'epic', taskId: 't5', state: 'done', outcome: 'merged', currentStep: 'done' }),
      row('s6', { parentKey: 'epic', taskId: 't6', currentStep: 'implement-improve' }),
      row('s7', { parentKey: 'epic', taskId: 't7', state: 'failed', currentStep: 'implement' }),
    ];
    const [run] = runningNow(rows).runs;
    expect(run).toMatchObject({ kind: 'epic', taskCount: 7, usd: 9, ownUsd: 0.5 });
    expect(run.tasks.map((task) => task.doing)).toEqual([
      'Reviewing',
      'Waits for s1',
      'Checks',
      'CI',
      'Merged',
      'Implementing',
      expect.not.stringMatching(/^(Implementing|Merged)$/),
    ]);
    expect(run.tasks[0]).toMatchObject({ key: 's1', usd: 3, etaAt: null });
    expect(run.tasks[3].etaAt).toBe('2026-11-30T10:00:00.000Z');
  });
});
