import { ConflictException } from '@nestjs/common';
import type { RunEntity } from '../entities';
import { conflict } from './command.repository';
import { refusedAsBusy, runBusy } from './run-busy';

const run = { key: 'epic-a', revision: 3 } as RunEntity;

describe('runBusy', () => {
  it('is a 409 with code RUN_BUSY, the state working and the text of the key', () => {
    const refused = runBusy('epic-a', run);

    expect(refused.getStatus()).toBe(409);
    expect(refused.getResponse()).toEqual({
      statusCode: 409,
      message: 'epic-a is already running',
      error: 'Conflict',
      code: 'RUN_BUSY',
      state: 'working',
      revision: 3,
    });
  });

  it('names no revision when it is given no run', () => {
    expect(runBusy('epic-a').getResponse()).not.toHaveProperty('revision');
  });
});

describe('refusedAsBusy', () => {
  it('is true for the refusal of a run that is already running only', () => {
    expect(refusedAsBusy(runBusy('epic-a', run))).toBe(true);
    expect(refusedAsBusy(conflict('REVISION_CONFLICT', 'moved', run))).toBe(false);
    expect(refusedAsBusy(new ConflictException('epic-a is already running'))).toBe(false);
    expect(refusedAsBusy(new Error('RUN_BUSY'))).toBe(false);
  });
});
