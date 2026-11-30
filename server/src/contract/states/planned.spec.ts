import { REASON } from '../reasons/reason-words';
import { isPlanned } from './planned';
import type { RunState } from './run-state';
import { stateWord } from './state-words';

const NOT_STARTED = { code: REASON.notStarted, on: 'backlog' as const, message: 'Waits for f95' };

describe('isPlanned', () => {
  it('is true only for a waiting run whose reason is NOT_STARTED', () => {
    expect(isPlanned('waiting', NOT_STARTED)).toBe(true);
    expect(isPlanned('waiting', { code: REASON.readyToMerge, on: 'merge', message: 'm' })).toBe(false);
    expect(isPlanned('waiting', null)).toBe(false);
    expect(isPlanned('waiting', undefined)).toBe(false);
    for (const state of ['working', 'stopped', 'done', 'failed'] as RunState[]) {
      expect(isPlanned(state, NOT_STARTED)).toBe(false);
    }
  });
});

describe('the word of a planned run', () => {
  it('reads Waiting to start, as a wait that the server works on', () => {
    expect(stateWord('waiting', NOT_STARTED, {}, (iso) => iso)).toMatchObject({
      word: 'Waiting to start',
      tone: 'working',
      icon: 'pending',
    });
  });
});
