import { ERROR_CODES } from '../reasons/error-codes';
import { ETA_MIN_MS, HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU, etaAt, etaPhase, etaWords, nextTryAt } from './eta';
import type { EtaPhase, RunKind } from './eta';
import { NEEDS_ANSWERS, REASON } from '../states/run-state';
import type { StateReason } from '../states/run-state';

const MIN = 60_000;
const reason = (code: string, extra: Partial<StateReason> = {}): StateReason => ({ code, message: code, ...extra });

describe('etaPhase', () => {
  it('reads a run that needs a person or is stopped as person', () => {
    expect(etaPhase('waiting', reason(NEEDS_ANSWERS))).toBe('person');
    expect(etaPhase('stopped', reason(REASON.stopped))).toBe('person');
    expect(etaPhase('waiting', reason(REASON.passedOn, { on: 'person' }))).toBe('person');
  });

  it('reads a failed run and a run that its planner holds as held', () => {
    expect(etaPhase('failed', reason(ERROR_CODES.STEP_FAILED))).toBe('held');
    expect(etaPhase('waiting', reason(ERROR_CODES.GIT_RULES, { on: 'planner' }))).toBe('held');
    expect(etaPhase('waiting', reason(ERROR_CODES.GIT_RULES))).toBe('held');
  });

  it('reads a part blocked on its children as moving by itself', () => {
    expect(etaPhase('waiting', reason(ERROR_CODES.SUBTASK_BLOCKED))).toBe('working');
  });

  it('reads a wait with a next try as timed', () => {
    const limit = { runtime: 'agent', resumesAt: '2026-11-19T20:00:00Z' };
    expect(etaPhase('waiting', reason(ERROR_CODES.RUNTIME_LIMIT, { limit }))).toBe('timed');
    expect(etaPhase('waiting', reason(ERROR_CODES.HOST_UNAVAILABLE, { retryAt: '2026-11-19T20:00:00Z' }))).toBe(
      'timed',
    );
  });

  it('reads a run that moves by itself as working', () => {
    expect(etaPhase('waiting', reason(REASON.agentPlace))).toBe('working');
    expect(etaPhase('waiting', reason('SUBTASKS_RUNNING'))).toBe('working');
    expect(etaPhase('working', null)).toBe('working');
  });

  it('reads a finished run as ended', () => {
    const ended: EtaPhase = 'ended';
    expect(etaPhase('done', null)).toBe(ended);
    expect(etaPhase('waiting', { ...reason(REASON.readyToMerge), on: 'merge' })).toBe(ended);
  });

  it('takes the next try from retryAt, then from the limit', () => {
    expect(nextTryAt(reason('X', { retryAt: 'a', limit: { runtime: 'r', resumesAt: 'b' } }))).toBe('a');
    expect(nextTryAt(reason('X', { limit: { runtime: 'r', resumesAt: 'b' } }))).toBe('b');
    expect(nextTryAt(null)).toBeNull();
  });
});

describe('etaWords', () => {
  const time = (iso: string): string => iso.slice(11, 16);
  const doneAt = '2026-11-19T19:40:00Z';
  const before = (ms: number): number => Date.parse(doneAt) - ms;

  it('reads 25 minutes with the time it is done', () => {
    expect(etaWords({ leftMs: 25 * MIN, doneAt }, before(25 * MIN), time)).toEqual({
      text: '~25m left',
      tip: 'done around 19:40 · rough estimate',
      leftMs: 25 * MIN,
    });
  });

  it('rounds to 15 minutes from an hour', () => {
    expect(etaWords({ leftMs: 130 * MIN, doneAt }, before(130 * MIN), time)).toMatchObject({
      text: '~2h 15m left',
      leftMs: 130 * MIN,
    });
    expect(etaWords({ leftMs: 120 * MIN, doneAt }, before(120 * MIN), time).text).toBe('~2h left');
  });

  it('never shows seconds for a tiny remainder', () => {
    const { text, leftMs } = etaWords({ leftMs: 20_000, doneAt }, before(20_000), time);
    expect(text).toBe('~5m left');
    expect(leftMs).toBe(20_000);
    expect(ETA_MIN_MS).toBe(MIN);
  });

  it.each<RunKind>(['plain', 'epic', 'subtask'])('reads a %s run the same way', () => {
    expect(etaWords({ leftMs: 25 * MIN, doneAt }, before(25 * MIN), time).text).toBe('~25m left');
  });

  it('counts a stored time down to now', () => {
    expect(etaWords({ leftMs: 25 * MIN, doneAt }, before(10 * MIN), time)).toMatchObject({
      text: '~10m left',
      leftMs: 10 * MIN,
    });
  });

  it('reads an estimate past its end as takes longer than usual, with no time', () => {
    const { text, tip } = etaWords(TAKES_LONGER, 0, time);
    expect(etaWords({ leftMs: 25 * MIN, doneAt }, before(-5 * MIN), time)).toEqual({ text, tip, leftMs: null });
    expect(etaWords({ leftMs: 25 * MIN, doneAt }, before(0), time)).toEqual({ text, tip, leftMs: null });
  });

  it('reads a run that waits for a person as waits for you', () => {
    expect(etaWords(WAITS_FOR_YOU, 0, time)).toEqual({ text: 'waits for you', tip: '', leftMs: null });
  });

  it('reads a run that its planner holds as with its planner', () => {
    expect(etaWords(HELD_BY_PLANNER, 0, time)).toEqual({ text: 'with its planner', tip: '', leftMs: null });
  });

  it('reads a run that has run longer than every earlier run as takes longer than usual, with no time', () => {
    expect(etaWords(TAKES_LONGER, 0, time)).toEqual({
      text: 'takes longer than usual',
      tip: 'it has run longer than every earlier run in this step · rough estimate',
      leftMs: null,
    });
  });
});

describe('etaAt', () => {
  const doneAt = '2026-11-19T19:40:00.000Z';
  const before = (minutes: number): number => Date.parse(doneAt) - minutes * MIN;

  it('counts a stored time down to now and never below 0', () => {
    expect(etaAt({ leftMs: 25 * MIN, doneAt }, before(10))).toEqual({ leftMs: 10 * MIN, doneAt });
    expect(etaAt({ leftMs: 25 * MIN, doneAt }, before(-5))).toEqual({ leftMs: 0, doneAt });
  });

  it('gives an estimate with no time back as it is', () => {
    expect(etaAt(WAITS_FOR_YOU, before(10))).toBe(WAITS_FOR_YOU);
    expect(etaAt(HELD_BY_PLANNER, before(10))).toBe(HELD_BY_PLANNER);
    expect(etaAt(TAKES_LONGER, before(10))).toBe(TAKES_LONGER);
  });
});
