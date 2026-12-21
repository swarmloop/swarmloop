import { TAKES_LONGER, WAITS_FOR_YOU } from '../../contract/views/eta';
import type { Subtask } from '../../contract/steps/subtask';
import type { TaskRunState } from '../../contract/steps/subtask';
import { emptyTable, MIN, NOW } from '../../eta/eta.spec-helpers';
import { etaAfter } from '../../eta/run-eta';
import { taskEtas } from './run-eta';

const now = Date.parse(NOW);

const task = (id: string, depends: string[] = []): Subtask => ({
  id,
  title: id,
  description: '',
  depends,
  files: [],
  proof: '',
  status: 'waiting',
});

const working: TaskRunState = { state: 'working', stateReason: null, outcome: null, currentStep: 'implement' };
const asking: TaskRunState = {
  state: 'waiting',
  stateReason: { code: 'NEEDS_ANSWERS', message: 'x' },
  outcome: null,
  currentStep: 'implement',
};

describe('run view eta', () => {
  it('gives each task its stored estimate, and a task not started the whole-subtask median', () => {
    const table = emptyTable();
    table.subtask = { steps: {}, visits: {}, whole: 50 * MIN };
    table.epic = { steps: {}, visits: {}, whole: null };
    const plan = [task('a'), task('b', ['a'])];
    const states = new Map([['a', working]]);
    const etas = new Map([['a', etaAfter(20 * MIN, NOW)]]);

    const shown = taskEtas(plan, states, etas, table, now);
    expect(shown.get('a')?.leftMs).toBe(20 * MIN);
    expect(shown.get('b')?.leftMs).toBe(50 * MIN);
  });

  it('gives a task whose run waits for a person WAITS_FOR_YOU', () => {
    const plan = [task('a')];
    const states = new Map([['a', asking]]);
    const etas = new Map([['a', WAITS_FOR_YOU]]);

    expect(taskEtas(plan, states, etas, emptyTable(), now).get('a')).toEqual(WAITS_FOR_YOU);
  });

  it('says a task takes longer than usual', () => {
    const plan = [task('a'), task('b', ['a'])];
    const states = new Map([['a', working]]);
    const etas = new Map([['a', TAKES_LONGER]]);

    expect(taskEtas(plan, states, etas, emptyTable(), now).get('a')).toEqual(TAKES_LONGER);
  });
});
