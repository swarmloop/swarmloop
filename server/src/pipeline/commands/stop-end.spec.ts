import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { stopEnd } from './stop-end';

describe('stopEnd', () => {
  it('waits for a code the table of waits has a row for', () => {
    expect(stopEnd(ERROR_CODES.REBASE_CONFLICT, 'conflict')).toEqual({
      status: 'waiting',
      reason: { code: ERROR_CODES.REBASE_CONFLICT, message: 'conflict' },
    });
  });

  it('fails with a code that has no row', () => {
    expect(stopEnd(ERROR_CODES.WORKSPACE_LOST, 'lost')).toEqual({
      status: 'failed',
      reason: { code: ERROR_CODES.WORKSPACE_LOST, message: 'lost' },
    });
  });
});
