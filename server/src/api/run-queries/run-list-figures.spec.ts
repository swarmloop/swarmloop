import { STEPS } from '../../contract/steps/steps';
import { stepProgress } from './run-list-figures';

const TOTAL = STEPS.filter((step) => step !== 'done').length;
const IMPLEMENT = STEPS.indexOf('implement');

describe('stepProgress', () => {
  it('counts the steps before a working run as done, the current as running, the rest as waiting', () => {
    expect(stepProgress({ status: 'running', currentStep: 'implement', state: 'working' })).toEqual({
      done: IMPLEMENT,
      running: 1,
      waiting: TOTAL - IMPLEMENT - 1,
      blocked: 0,
    });
  });

  it('counts the current step of a waiting run as waiting', () => {
    expect(stepProgress({ status: 'waiting', currentStep: 'implement', state: 'waiting' })).toEqual({
      done: IMPLEMENT,
      running: 0,
      waiting: TOTAL - IMPLEMENT,
      blocked: 0,
    });
  });

  it('counts the current step of a failed run as blocked', () => {
    expect(stepProgress({ status: 'failed', currentStep: 'implement', state: 'failed' })).toEqual({
      done: IMPLEMENT,
      running: 0,
      waiting: TOTAL - IMPLEMENT - 1,
      blocked: 1,
    });
  });

  it('counts every step of a done run as done', () => {
    expect(stepProgress({ status: 'done', currentStep: 'done', state: 'done' })).toEqual({
      done: TOTAL,
      running: 0,
      waiting: 0,
      blocked: 0,
    });
  });
});
