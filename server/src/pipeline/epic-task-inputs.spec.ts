import { REASON } from '../contract/states/run-state';
import type { Subtask } from '../contract/steps/subtask';
import { MIN, NOW } from '../eta/eta.spec-helpers';
import type { EpicTaskRun } from '../history/kept-figures/run-eta.store';
import { epicTaskInputs } from './epic-task-inputs';

const now = Date.parse(NOW);

const subtask = (id: string, status: Subtask['status'] = 'pending'): Subtask => ({
  id,
  title: id,
  description: '',
  depends: [],
  files: [],
  proof: '',
  status,
});

const run = (taskId: string, extra: Partial<EpicTaskRun> = {}): EpicTaskRun => ({
  id: 1,
  key: `epic-${taskId}`,
  status: 'running',
  taskId,
  eta: null,
  state: 'working',
  stateReason: null,
  mergeOutcome: null,
  currentStep: 'implement',
  ...extra,
});

describe('epicTaskInputs', () => {
  it('gives each task of the plan the status of its own run, a task with no run waiting, and the settled ones as planned', () => {
    const plan = [
      subtask('pending'),
      subtask('running'),
      subtask('green'),
      subtask('blocked'),
      subtask('merged', 'merged'),
      subtask('skipped', 'skipped'),
    ];
    const runs = [
      run('running', { eta: JSON.stringify({ leftMs: 0, doneAt: new Date(now + 20 * MIN).toISOString() }) }),
      run('green', {
        state: 'waiting',
        stateReason: JSON.stringify({ code: REASON.readyToMerge, message: 'x', on: 'merge' }),
      }),
      run('blocked', { state: 'failed', stateReason: JSON.stringify({ code: 'STEP_FAILED', message: 'x' }) }),
    ];

    expect(epicTaskInputs(plan, runs, now)).toEqual([
      { id: 'pending', status: 'waiting', depends: [] },
      {
        id: 'running',
        status: 'running',
        depends: [],
        eta: { leftMs: 20 * MIN, doneAt: new Date(now + 20 * MIN).toISOString() },
      },
      { id: 'green', status: 'green', depends: [] },
      { id: 'blocked', status: 'blocked', depends: [] },
      { id: 'merged', status: 'merged', depends: [] },
      { id: 'skipped', status: 'skipped', depends: [] },
    ]);
  });

  it('counts the stored estimate of a task down to the time it is read at', () => {
    const plan = [subtask('running')];
    const runs = [
      run('running', { eta: JSON.stringify({ leftMs: 0, doneAt: new Date(now + 20 * MIN).toISOString() }) }),
    ];

    expect(epicTaskInputs(plan, runs, now + 15 * MIN)[0].eta?.leftMs).toBe(5 * MIN);
  });

  it('leaves out the estimate of a run that has none, and of a run that is not a task of the plan', () => {
    const plan = [subtask('running')];
    const runs = [run('running'), run('other', { eta: JSON.stringify({ leftMs: 0, doneAt: null }) })];

    expect(epicTaskInputs(plan, runs, now)).toEqual([{ id: 'running', status: 'running', depends: [] }]);
  });
});
