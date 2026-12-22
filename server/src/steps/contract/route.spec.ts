import type { Route } from './step-contract';
import { PERSON_ACTION, routeToEnd, stopRoute } from './route';

const issues = [{ id: '1', source: 'review', title: 'fix it', body: 'details' }];

const CASES: [string, Route, { outcome: string; moveTo?: string; exitCode: number }][] = [
  ['next', { to: 'next' }, { outcome: 'ok', exitCode: 0 }],
  ['jump', { to: 'jump', step: 'commit' }, { outcome: 'ok', moveTo: 'commit', exitCode: 0 }],
  ['return', { to: 'return', step: 'implement', issues }, { outcome: 'waiting', moveTo: 'implement', exitCode: 0 }],
  ['wait', { to: 'wait', reason: 'questions' }, { outcome: 'waiting', exitCode: 0 }],
  ['wait on a held code', { to: 'wait', reason: 'stuck', code: 'GIT_RULES' }, { outcome: 'waiting', exitCode: 1 }],
  ['wait on a person', { to: 'wait', reason: 'stuck', code: 'PIPELINE_UNFIXED' }, { outcome: 'waiting', exitCode: 1 }],
  ['wait on children', { to: 'wait', reason: 'stuck', code: 'SUBTASK_BLOCKED' }, { outcome: 'waiting', exitCode: 0 }],
  ['fail', { to: 'fail', error: { code: 'x', message: 'boom' } }, { outcome: 'failed', exitCode: 1 }],
];

describe('routeToEnd', () => {
  it.each(CASES)('maps %s to its outcome, move and default exit code', (_name, route, expected) => {
    expect(routeToEnd(route)).toEqual({ moveTo: undefined, ...expected });
  });

  it.each(CASES)('keeps an explicit exit code on %s', (_name, route, expected) => {
    expect(routeToEnd(route, 7)).toEqual({ moveTo: undefined, ...expected, exitCode: 7 });
  });
});

describe('stopRoute', () => {
  it('waits when the code has a row in the table of waits', () => {
    expect(stopRoute('GIT_RULES', 'a git rule refuses it')).toEqual({
      to: 'wait',
      reason: `a git rule refuses it. ${PERSON_ACTION}`,
      code: 'GIT_RULES',
    });
  });

  it('ends a wait on children with its message and no person action', () => {
    expect(stopRoute('SUBTASK_BLOCKED', 'a part is blocked')).toEqual({
      to: 'wait',
      reason: 'a part is blocked',
      code: 'SUBTASK_BLOCKED',
    });
  });

  it('fails with its code when the code has no row', () => {
    expect(stopRoute('CHECK_FAILED', 'checks failed')).toEqual({
      to: 'fail',
      error: { code: 'CHECK_FAILED', message: 'checks failed' },
      code: 'CHECK_FAILED',
    });
  });
});
