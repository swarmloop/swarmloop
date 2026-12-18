import { TAKES_LONGER, WAITS_FOR_YOU } from '../../contract/views/eta';
import type { Subtask } from '../../contract/steps/subtask';
import type { TaskRunState } from '../../contract/steps/subtask';
import { emptyTable, MIN, NOW } from '../../eta/eta.spec-helpers';
import { etaAfter } from '../../eta/run-eta';
import { runViewEta, taskEtas } from './run-eta';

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
const stuck: TaskRunState = {
  state: 'failed',
  stateReason: { code: 'STEP_FAILED', message: 'x' },
  outcome: null,
  currentStep: 'implement',
};

describe('run view eta', () => {
  it('gives the header, the list and the Tasks rows one estimate, and a task not started the whole-subtask median', () => {
    const table = emptyTable();
    table.subtask = { steps: {}, visits: {}, whole: 50 * MIN };
    table.epic = { steps: {}, visits: {}, whole: null };
    const plan = [task('a'), task('b', ['a'])];
    const states = new Map([['a', working]]);
    const etas = new Map([['a', etaAfter(20 * MIN, NOW)]]);

    const shown = taskEtas(plan, states, etas, table, now);
    expect(shown.get('a')?.leftMs).toBe(20 * MIN);
    expect(shown.get('b')?.leftMs).toBe(50 * MIN);

    const whole = runViewEta(etaAfter(5 * MIN, NOW), 'research', plan, states, etas, table, 3, now);
    expect(whole?.leftMs).toBeGreaterThanOrEqual(70 * MIN);
    expect(runViewEta(etaAfter(5 * MIN, NOW), 'research', undefined, new Map(), new Map(), table, 3, now)?.leftMs).toBe(
      5 * MIN,
    );
  });

  it('gives a task whose run waits for a person none, and the epic none', () => {
    const plan = [task('a')];
    const states = new Map([['a', asking]]);
    const etas = new Map([['a', WAITS_FOR_YOU]]);

    expect(taskEtas(plan, states, etas, emptyTable(), now).get('a')).toEqual(WAITS_FOR_YOU);
    expect(runViewEta(etaAfter(5 * MIN, NOW), 'implement', plan, states, etas, emptyTable(), 3, now)).toEqual(
      WAITS_FOR_YOU,
    );
  });

  it('makes an epic wait for you when one task is blocked while another still works', () => {
    const plan = [task('a'), task('b')];
    const states = new Map([
      ['a', stuck],
      ['b', working],
    ]);
    const etas = new Map([['b', etaAfter(10 * MIN, NOW)]]);

    expect(runViewEta(etaAfter(5 * MIN, NOW), 'implement', plan, states, etas, emptyTable(), 3, now)).toEqual(
      WAITS_FOR_YOU,
    );
  });

  it('says a task takes longer than usual, and the epic too when it is on the longest chain', () => {
    const plan = [task('a'), task('b', ['a'])];
    const states = new Map([['a', working]]);
    const etas = new Map([['a', TAKES_LONGER]]);

    expect(taskEtas(plan, states, etas, emptyTable(), now).get('a')).toEqual(TAKES_LONGER);
    expect(runViewEta(etaAfter(5 * MIN, NOW), 'implement', plan, states, etas, emptyTable(), 3, now)).toEqual(
      TAKES_LONGER,
    );
  });

  it('gives no estimate to a run that has none', () => {
    expect(runViewEta(undefined, 'implement', undefined, new Map(), new Map(), emptyTable(), 3, now)).toBeUndefined();
  });
});
