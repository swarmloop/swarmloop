import { ERROR_CODES } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../reasons/reason-words';
import {
  FAILED_ENDS,
  STEP_PLACE_WAITS,
  WAITS,
  awaitedTasks,
  failedCode,
  blockedOnPerson,
  heldByPlanner,
  movesOnlyByPerson,
  nextTryAt,
  outsideWaitOf,
  outsideWaitOfRun,
  stepRuns,
  waitOrFail,
  waitsForYou,
  waitsOnLimit,
} from './waits';

const OUTSIDE_CODES = Object.keys(WAITS).filter((code) => WAITS[code].on === 'outside');
const HELD_CODES: string[] = [
  ERROR_CODES.GIT_RULES,
  ERROR_CODES.REBASE_CONFLICT,
  ERROR_CODES.PARENT_TREE_CONFLICT,
  ERROR_CODES.BRANCH_IN_USE,
  ERROR_CODES.BRANCH_DIVERGED,
  ERROR_CODES.CI_NOT_RUN,
  ERROR_CODES.TEST_FLAKY,
  REASON.ciLogUnavailable,
  REASON.ciTimeout,
  REASON.stalled,
  REASON.loopLimit,
  REASON.didNotFit,
];
const PERSON_CODES: string[] = [
  ERROR_CODES.SPEND_LIMIT,
  NEEDS_ANSWERS,
  REASON.returned,
  ERROR_CODES.PIPELINE_UNFIXED,
  REASON.passedOn,
];
const waiting = (code: string, extra: { on?: 'person' | 'planner' } = {}) => ({ code, message: 'm', ...extra });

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
    expect(WAITS[ERROR_CODES.SUBTASK_BLOCKED]).toEqual({ on: 'run', end: 'children' });
    expect(WAITS[ERROR_CODES.SPEND_LIMIT]).toEqual({ on: 'person', end: 'spend' });
    expect(WAITS[REASON.loopLimit]).toEqual({ on: 'planner', end: 'person' });
    expect(WAITS[REASON.readyToMerge]).toEqual({ on: 'merge', end: 'merge' });
    expect(WAITS[REASON.notStarted]).toEqual({ on: 'backlog', end: 'backlog' });
  });

  it('gives each held code to the planner, and a passed-on stop to a person', () => {
    for (const code of HELD_CODES) {
      expect(WAITS[code]).toEqual({ on: 'planner', end: 'person' });
    }
    expect(WAITS[REASON.passedOn]).toEqual({ on: 'person', end: 'person' });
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

describe('heldByPlanner and waitsForYou', () => {
  it('gives each held code to the planner and none to a person', () => {
    for (const code of HELD_CODES) {
      expect(heldByPlanner('waiting', waiting(code))).toBe(true);
      expect(waitsForYou('waiting', waiting(code))).toBe(false);
    }
  });

  it('gives each person code to a person and none to the planner', () => {
    for (const code of PERSON_CODES) {
      expect(waitsForYou('waiting', waiting(code))).toBe(true);
      expect(heldByPlanner('waiting', waiting(code))).toBe(false);
    }
  });

  it('holds a failed run for its planner, and gives it to no person', () => {
    expect(heldByPlanner('failed', waiting(ERROR_CODES.STEP_FAILED))).toBe(true);
    expect(waitsForYou('failed', waiting(ERROR_CODES.SPEND_LIMIT))).toBe(false);
  });

  it('reads the code row, never the stored on', () => {
    expect(heldByPlanner('waiting', waiting(ERROR_CODES.GIT_RULES, { on: 'person' }))).toBe(true);
    expect(waitsForYou('waiting', waiting(ERROR_CODES.PIPELINE_UNFIXED, { on: 'planner' }))).toBe(true);
  });

  it('gives a wait on the children of a part to neither', () => {
    expect(heldByPlanner('waiting', waiting(ERROR_CODES.SUBTASK_BLOCKED))).toBe(false);
    expect(waitsForYou('waiting', waiting(ERROR_CODES.SUBTASK_BLOCKED))).toBe(false);
  });
});

describe('blockedOnPerson', () => {
  it('is true for a held code, a person row and a blocked part', () => {
    expect(blockedOnPerson('waiting', waiting(ERROR_CODES.GIT_RULES))).toBe(true);
    expect(blockedOnPerson('waiting', waiting(ERROR_CODES.SPEND_LIMIT))).toBe(true);
    expect(blockedOnPerson('waiting', waiting(ERROR_CODES.SUBTASK_BLOCKED))).toBe(true);
  });

  it('is false for an open wait, a child wait and a failed run', () => {
    for (const code of [NEEDS_ANSWERS, REASON.returned, REASON.stalled, ERROR_CODES.SUBTASKS_RUNNING]) {
      expect(blockedOnPerson('waiting', waiting(code))).toBe(false);
    }
    expect(blockedOnPerson('failed', waiting(ERROR_CODES.STEP_FAILED))).toBe(false);
  });
});

describe('stepRuns', () => {
  const placeWait = (code: string) => ({ code, message: 'm', on: WAITS[code].on });

  it('is true for a working run', () => {
    expect(stepRuns('working', null)).toBe(true);
  });

  it('is true for a run whose agent start waits for a free place or the pause', () => {
    for (const code of STEP_PLACE_WAITS) expect(stepRuns('waiting', placeWait(code))).toBe(true);
  });

  it('is false for a queued run and for every other wait', () => {
    const codes = [
      REASON.queued,
      NEEDS_ANSWERS,
      REASON.asksPlanner,
      REASON.readyToMerge,
      ERROR_CODES.SUBTASK_WAITING,
      ERROR_CODES.RUNTIME_LIMIT,
    ];
    for (const code of codes) expect(stepRuns('waiting', placeWait(code))).toBe(false);
  });

  it('lists the place rows of WAITS except queued', () => {
    const placeCodes = Object.keys(WAITS).filter((code) => WAITS[code].on === 'place' && code !== REASON.queued);
    expect([...STEP_PLACE_WAITS].sort()).toEqual(placeCodes.sort());
  });
});

describe('movesOnlyByPerson', () => {
  it('is true exactly for the rows of WAITS on a person that only a person ends', () => {
    const only = Object.keys(WAITS).filter((code) => WAITS[code].on === 'person' && WAITS[code].end === 'person');
    expect(only.length).toBeGreaterThan(0);
    for (const code of Object.keys(WAITS)) expect(movesOnlyByPerson(code)).toBe(only.includes(code));
  });

  it('is false for a wait that ends by spend, a held wait and an unknown code', () => {
    expect(movesOnlyByPerson(ERROR_CODES.SPEND_LIMIT)).toBe(false);
    expect(movesOnlyByPerson(ERROR_CODES.GIT_RULES)).toBe(false);
    expect(movesOnlyByPerson('NOPE')).toBe(false);
    expect(movesOnlyByPerson(undefined)).toBe(false);
  });
});

/** Codes that are thrown or answered but never end a run, so they have no words of their own. */
const NEVER_END_A_RUN: string[] = [
  ERROR_CODES.RUN_BUSY,
  ERROR_CODES.REVISION_CONFLICT,
  ERROR_CODES.RESOURCE_UNKNOWN,
  ERROR_CODES.SESSION_INCOMPATIBLE,
  ERROR_CODES.AGENT_ENDED_EARLY,
  ERROR_CODES.AGENT_LOOPING,
];

describe('the ends of a run', () => {
  it.each(Object.values(ERROR_CODES))('%s is a wait, a failed end, or a code that never ends a run', (code) => {
    const ends = [Object.hasOwn(WAITS, code), FAILED_ENDS.includes(code), NEVER_END_A_RUN.includes(code)];
    expect(ends.filter(Boolean)).toHaveLength(1);
  });

  it('reads an unlisted or missing code as a failed step', () => {
    expect(failedCode(ERROR_CODES.WORKSPACE_LOST)).toBe(ERROR_CODES.WORKSPACE_LOST);
    expect(failedCode('OLD_CODE')).toBe(ERROR_CODES.STEP_FAILED);
    expect(failedCode(undefined)).toBe(ERROR_CODES.STEP_FAILED);
  });
});

describe('awaitedTasks', () => {
  const tasks = [
    { slug: 'f1', merged: false },
    { slug: 'f2', merged: true },
  ];

  it('gives the unmerged tasks of a run that waits for main, and none for another code', () => {
    expect(awaitedTasks(REASON.waitsForMain, tasks)).toEqual([{ slug: 'f1', merged: false }]);
    expect(awaitedTasks(ERROR_CODES.HOST_UNAVAILABLE, tasks)).toEqual([]);
  });
});
