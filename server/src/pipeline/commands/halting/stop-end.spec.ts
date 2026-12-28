import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { HELD_ACTION } from '../../../steps/contract/route';
import { stopEnd } from './stop-end';

describe('stopEnd', () => {
  it('waits for a code the table of waits has a row for, and names the planner that holds it', () => {
    expect(stopEnd(ERROR_CODES.REBASE_CONFLICT, 'conflict')).toEqual({
      status: 'waiting',
      reason: { code: ERROR_CODES.REBASE_CONFLICT, message: `conflict. ${HELD_ACTION}` },
    });
  });

  it('fails with a code that has no row', () => {
    expect(stopEnd(ERROR_CODES.WORKSPACE_LOST, 'lost')).toEqual({
      status: 'failed',
      reason: { code: ERROR_CODES.WORKSPACE_LOST, message: 'lost' },
    });
  });
});
