import { ERROR_CODES } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../reasons/reason-words';
import { actionsFor } from './run-actions';

describe('actionsFor a waiting run', () => {
  it('offers a planned run no action: only the backlog starts it', () => {
    expect(actionsFor('waiting', REASON.notStarted)).toEqual([]);
  });

  it.each([
    [null, ['resume', 'replay', 'rebase']],
    [REASON.queued, []],
    [REASON.agentPlace, ['stop', 'replay']],
    [REASON.serverPause, ['stop', 'replay']],
    [REASON.readyToMerge, ['replay', 'rebase']],
    [ERROR_CODES.HOST_UNAVAILABLE, ['stop', 'resume', 'replay', 'rebase']],
    [NEEDS_ANSWERS, ['answer', 'replay', 'rebase']],
    [REASON.checkFailed, ['resume', 'replay', 'rebase']],
    [ERROR_CODES.PIPELINE_UNFIXED, ['resume', 'replay', 'rebase']],
    [ERROR_CODES.SPEND_LIMIT, ['resume', 'replay', 'rebase']],
    [ERROR_CODES.STEP_FAILED, ['replay', 'rebase']],
    ['SOMETHING_UNKNOWN', ['replay', 'rebase']],
  ])('keeps the actions of the wait %s', (code, actions) => {
    expect(actionsFor('waiting', code)).toEqual(actions);
  });

  it.each([REASON.passedOn, ERROR_CODES.GIT_RULES, REASON.stalled, REASON.loopLimit, ERROR_CODES.SUBTASK_BLOCKED])(
    'lets a person resume, replay or rebase the wait %s',
    (code) => {
      expect(actionsFor('waiting', code)).toEqual(['resume', 'replay', 'rebase']);
    },
  );

  it('lets a person replay or rebase a rebase conflict, and resume it once it is parked', () => {
    expect(actionsFor('waiting', ERROR_CODES.REBASE_CONFLICT)).toEqual(['replay', 'rebase']);
    expect(actionsFor('waiting', ERROR_CODES.REBASE_CONFLICT, { parkedConflict: true })).toEqual([
      'resume',
      'replay',
      'rebase',
    ]);
  });
});

describe('actionsFor a failed run', () => {
  it('lets a person resume, replay or rebase it', () => {
    expect(actionsFor('failed', ERROR_CODES.STEP_FAILED)).toEqual(['resume', 'replay', 'rebase']);
  });
});
