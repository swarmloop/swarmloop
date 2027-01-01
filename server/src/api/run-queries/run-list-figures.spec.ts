import { STEPS } from '../../contract/steps/steps';
import { stepProgress } from './run-list-figures';

const FLOW = STEPS.filter((step) => step !== 'done');

describe('stepProgress', () => {
  it('counts each status word in its segment', () => {
    const words = new Map([
      ['requirements', 'done'],
      ['research', 'skipped'],
      ['plan', 'preparing'],
      ['implement', 'running'],
      ['checks', 'failed'],
      ['commit', 'returned'],
      ['merge-request', 'waiting'],
      ['pipeline', 'again'],
    ]);
    expect(stepProgress(words)).toEqual({ done: 2, running: 2, waiting: FLOW.length - 5, blocked: 1 });
  });

  it('counts a step with no row as waiting', () => {
    expect(stepProgress(new Map())).toEqual({ done: 0, running: 0, waiting: FLOW.length, blocked: 0 });
  });

  it('counts code review once, whatever reviewer rows there are', () => {
    const words = new Map([
      ['code-review', 'done'],
      ['code-review-code', 'done'],
      ['code-review-behavior', 'running'],
    ]);
    expect(stepProgress(words)).toEqual({ done: 1, running: 0, waiting: FLOW.length - 1, blocked: 0 });
  });

  it('counts every step of a finished run as done', () => {
    const words = new Map(FLOW.map((step) => [step, 'done']));
    expect(stepProgress(words)).toEqual({ done: FLOW.length, running: 0, waiting: 0, blocked: 0 });
  });
});
