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
});
