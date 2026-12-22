import { endedBySignal, stoppedFromOutside } from './result';

describe('stoppedFromOutside', () => {
  it.each(['SIGTERM', 'SIGKILL', 'SIGHUP'])('is true for a recorded %s', (signal) => {
    expect(stoppedFromOutside({ signal })).toBe(true);
  });

  it.each(['SIGSEGV', 'SIGABRT'])('is false for a crash by %s', (signal) => {
    expect(stoppedFromOutside({ signal })).toBe(false);
  });

  it('is false with no recorded signal', () => {
    expect(stoppedFromOutside({})).toBe(false);
  });
});

describe('endedBySignal', () => {
  it('records the signal of an exit code above 128 that no answer or kill of ours explains', () => {
    expect(endedBySignal(129, false, false, {})).toEqual({ signal: 'SIGHUP' });
  });

  it('records no signal for an ordinary exit code', () => {
    expect(endedBySignal(1, false, false, {})).toEqual({});
  });

  it('records no signal for an end that an answer explains', () => {
    expect(endedBySignal(129, true, false, {})).toEqual({});
  });

  it('records no signal for exit 137 of a container with a memory cap, which is the cap killing it', () => {
    expect(endedBySignal(137, false, false, { memoryCapBytes: 1 << 30 })).toEqual({});
  });

  it('records SIGKILL for exit 137 of a capped container that a person stopped', () => {
    expect(endedBySignal(137, false, true, { memoryCapBytes: 1 << 30 })).toEqual({ signal: 'SIGKILL' });
  });
});
