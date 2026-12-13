import { ERROR_CODES } from '../reasons/error-codes';
import { REASON } from '../reasons/reason-words';
import { WAITS, nextTryAt, outsideWaitOf, outsideWaitOfRun, waitOrFail, waitsOnLimit } from './waits';

const OUTSIDE_CODES = Object.keys(WAITS).filter((code) => WAITS[code].on === 'outside');

describe('WAITS', () => {
  it('keeps the ends of the outside waits', () => {
    expect(OUTSIDE_CODES.map((code) => [code, WAITS[code].end])).toEqual([
      [ERROR_CODES.RUNTIME_LIMIT, 'cooldown'],
      [ERROR_CODES.HOST_UNAVAILABLE, 'time'],
      [ERROR_CODES.CI_NOT_STARTED, 'time'],
      [ERROR_CODES.DOCKER_UNAVAILABLE, 'docker'],
      [ERROR_CODES.DISK_LOW, 'disk'],
      [ERROR_CODES.GIT_AUTH, 'connection'],
    ]);
  });

  it('names what each other wait waits on', () => {
    expect(WAITS[REASON.agentPlace]).toMatchObject({ on: 'place' });
    expect(WAITS[REASON.serverPause]).toMatchObject({ on: 'place' });
    expect(WAITS[REASON.asksPlanner]).toEqual({ on: 'planner', end: 'planner' });
    expect(WAITS[ERROR_CODES.SUBTASK_WAITING]).toEqual({ on: 'run', end: 'children' });
    expect(WAITS[ERROR_CODES.SPEND_LIMIT]).toEqual({ on: 'person', end: 'spend' });
    expect(WAITS[REASON.loopLimit]).toEqual({ on: 'person', end: 'person' });
    expect(WAITS[REASON.readyToMerge]).toEqual({ on: 'merge', end: 'merge' });
    expect(WAITS[REASON.notStarted]).toEqual({ on: 'backlog', end: 'backlog' });
  });

  it('has no row for a code that ends a run failed', () => {
    for (const code of [ERROR_CODES.STEP_FAILED, ERROR_CODES.INPUT_MISSING, REASON.checkFailed, REASON.stopped]) {
      expect(WAITS).not.toHaveProperty(code);
    }
  });
});

describe('waitsOnLimit', () => {
  it('says which waits are limits', () => {
    for (const code of [ERROR_CODES.SPEND_LIMIT, REASON.loopLimit, REASON.didNotFit]) {
      expect(waitsOnLimit('waiting', { code, message: 'm' })).toBe(true);
    }
    for (const code of [
      ERROR_CODES.PIPELINE_UNFIXED,
      ERROR_CODES.STEP_FAILED,
      ERROR_CODES.GIT_RULES,
      ERROR_CODES.HOST_UNAVAILABLE,
    ]) {
      expect(waitsOnLimit('waiting', { code, message: 'm' })).toBe(false);
    }
    expect(waitsOnLimit('failed', { code: ERROR_CODES.SPEND_LIMIT, message: 'm' })).toBe(false);
    expect(waitsOnLimit('waiting', null)).toBe(false);
  });
});

describe('outsideWaitOf', () => {
  it('reads each code of the table with its next try', () => {
    for (const code of OUTSIDE_CODES) {
      expect(outsideWaitOf({ code, message: 'm' })).toEqual({ code, message: 'm', retryAt: null });
    }
    expect(outsideWaitOf({ code: ERROR_CODES.CI_NOT_STARTED, message: 'm', retryAt: 't1' })?.retryAt).toBe('t1');
    expect(outsideWaitOf({ code: ERROR_CODES.RUNTIME_LIMIT, message: 'm', resumesAt: 't2' })?.retryAt).toBe('t2');
  });

  it('reads a stored record like a thrown error', () => {
    const record = { code: 'HOST_UNAVAILABLE', message: 'down', retryAt: '2026-11-26T10:00:00.000Z' };
    expect(outsideWaitOf(record)).toEqual(record);
  });

  it('reads null for anything else', () => {
    expect(outsideWaitOf(null)).toBeNull();
    expect(outsideWaitOf('HOST_UNAVAILABLE')).toBeNull();
    expect(outsideWaitOf({ code: 'STEP_FAILED', message: 'm' })).toBeNull();
    expect(outsideWaitOf({ code: 'SPEND_LIMIT', message: 'm' })).toBeNull();
    expect(outsideWaitOf({ code: 'toString', message: 'm' })).toBeNull();
    expect(outsideWaitOf({ message: 'm' })).toBeNull();
    expect(outsideWaitOf({ code: 'HOST_UNAVAILABLE', message: 1 })).toBeNull();
  });
});

describe('outsideWaitOfRun', () => {
  it('gives the row of a waiting run, and none for a run in another status', () => {
    expect(outsideWaitOfRun('waiting', 'DISK_LOW')).toEqual({ on: 'outside', end: 'disk' });
    expect(outsideWaitOfRun('failed', 'DISK_LOW')).toBeNull();
    expect(outsideWaitOfRun('waiting', 'GIT_AUTH')).toEqual({ on: 'outside', end: 'connection' });
  });

  it('gives nothing for a run in another status or a wait on something else', () => {
    expect(outsideWaitOfRun('running', 'GIT_AUTH')).toBeNull();
    expect(outsideWaitOfRun('failed', 'GIT_AUTH')).toBeNull();
    expect(outsideWaitOfRun('waiting', 'SPEND_LIMIT')).toBeNull();
  });

  it('reads null for an unknown code, null or undefined', () => {
    expect(outsideWaitOfRun('waiting', 'toString')).toBeNull();
    expect(outsideWaitOfRun('waiting', null)).toBeNull();
    expect(outsideWaitOfRun('waiting', undefined)).toBeNull();
  });
});

describe('nextTryAt', () => {
  const every = 5 * 60_000;
  const start = Date.parse('2026-11-12T10:00:00.000Z');

  it('gives the same time for every now inside one interval', () => {
    const times = [0, 1, 60_000, every - 1].map((offset) => nextTryAt(start + offset, every));
    expect(new Set(times)).toEqual(new Set(['2026-11-12T10:05:00.000Z']));
  });

  it('gives the next boundary once the interval has passed', () => {
    expect(nextTryAt(start + every, every)).toBe('2026-11-12T10:10:00.000Z');
    expect(nextTryAt(start + every + 1, every)).toBe('2026-11-12T10:10:00.000Z');
  });
});

describe('waitOrFail', () => {
  it('waits for a code with a row and returns the row', () => {
    expect(waitOrFail(ERROR_CODES.REBASE_CONFLICT)).toEqual({
      status: 'waiting',
      wait: WAITS[ERROR_CODES.REBASE_CONFLICT],
    });
  });

  it('fails for a code with no row', () => {
    expect(waitOrFail(ERROR_CODES.WORKSPACE_LOST)).toEqual({ status: 'failed', wait: null });
  });
});
