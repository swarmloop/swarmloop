import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import type { Route } from './step-contract';
import { HELD_ACTION, PERSON_ACTION, reasonText, routeToEnd, stopRoute } from './route';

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

describe('reasonText', () => {
  it('names the planner that holds a held code, and tells no person to press Resume', () => {
    const text = reasonText(REASON.loopLimit, 'implement ran 3 times (MAX_RETURNS)');
    expect(text).toBe(`implement ran 3 times (MAX_RETURNS). ${HELD_ACTION}`);
    expect(text).not.toContain('Resume');
  });

  it('keeps the message of a code with no row', () => {
    expect(reasonText('CHECK_FAILED', 'checks failed')).toBe('checks failed');
  });

  it('ends a message that already has its period with one period before the sentence of who acts', () => {
    expect(reasonText(REASON.loopLimit, 'checks ran 3 times.')).toBe(`checks ran 3 times. ${HELD_ACTION}`);
    expect(reasonText(ERROR_CODES.PIPELINE_UNFIXED, 'still red.')).toBe(`still red. ${PERSON_ACTION}`);
  });
});

describe('reasonText, said twice', () => {
  it.each([
    [REASON.loopLimit, HELD_ACTION],
    [ERROR_CODES.PIPELINE_UNFIXED, PERSON_ACTION],
  ])('adds the sentence of %s once', (code, action) => {
    const once = reasonText(code, 'it stopped');
    expect(reasonText(code, once)).toBe(once);
    expect(once.split(action)).toHaveLength(2);
  });

  it('keeps the text of any other code', () => {
    expect(reasonText('CHECK_FAILED', `x ${HELD_ACTION}`)).toBe(`x ${HELD_ACTION}`);
  });
});

describe('stopRoute', () => {
  it('waits when the code has a row in the table of waits', () => {
    expect(stopRoute('GIT_RULES', 'a git rule refuses it')).toEqual({
      to: 'wait',
      reason: `a git rule refuses it. ${HELD_ACTION}`,
      code: 'GIT_RULES',
    });
  });

  it('gives a person code and a pass-on to a person the person action', () => {
    expect(stopRoute('PIPELINE_UNFIXED', 'still red')).toMatchObject({ reason: `still red. ${PERSON_ACTION}` });
    expect(stopRoute(REASON.passedOn, 'Yours')).toMatchObject({ reason: `Yours. ${PERSON_ACTION}` });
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
