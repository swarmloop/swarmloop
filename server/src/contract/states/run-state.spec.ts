import { ERROR_CODES } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON, RUN_STATES } from './run-state';
import { actionsFor, AUTO_RETRY_CODES, NEEDS_PERSON, TIMED_RETRY_CODES } from '../commands/run-actions';
import {
  BACKLOG_PLANNER_ACTOR,
  needsPerson,
  OUTCOME_WORDS,
  STATE_WORDS,
  stateWord,
  stoppedWords,
  taskStateWord,
} from './state-words';
import { WAITS } from './waits';

describe('RUN_STATES', () => {
  it('is exactly the five states, in order', () => {
    expect(RUN_STATES).toEqual(['working', 'waiting', 'stopped', 'done', 'failed']);
  });
});

describe('actionsFor a block that a person can fix', () => {
  it.each([
    ERROR_CODES.DISK_LOW,
    ERROR_CODES.WORKSPACE_LOST,
    ERROR_CODES.BRANCH_IN_USE,
    ERROR_CODES.BRANCH_DIVERGED,
    ERROR_CODES.SUBTASK_BLOCKED,
    ERROR_CODES.TEST_FLAKY,
    ERROR_CODES.GIT_RULES,
  ])('offers Resume after %s', (code) => {
    expect(actionsFor('waiting', code)).toEqual(['resume', 'replay', 'rebase']);
  });
});

describe('SAME_INPUT, a refused start that a planner is asked about', () => {
  it('has the actions, the list placement and the working planner word of ASKS_PLANNER, and needs no person', () => {
    expect(actionsFor('waiting', REASON.sameInput)).toEqual(actionsFor('waiting', REASON.asksPlanner));
    expect(AUTO_RETRY_CODES).toContain(REASON.sameInput);
    expect(Object.keys(NEEDS_PERSON)).not.toContain(REASON.sameInput);
    expect(needsPerson('waiting', { code: REASON.sameInput, message: 'x' })).toBe(false);
    expect(stateWord('waiting', { code: REASON.sameInput, message: 'x' }, {}, String)).toEqual(
      stateWord('waiting', { code: REASON.asksPlanner, message: 'x' }, {}, String),
    );
  });
});

describe('WAITS_FOR_MAIN, a run that waits for a green main', () => {
  it('offers stop, resume, replay and rebase, reads its stored words as working and needs no person', () => {
    const reason = { code: REASON.waitsForMain, message: 'waits for a green main of web' };
    expect(actionsFor('waiting', REASON.waitsForMain)).toEqual(['stop', 'resume', 'replay', 'rebase']);
    expect(Object.keys(NEEDS_PERSON)).not.toContain(REASON.waitsForMain);
    expect(needsPerson('waiting', reason)).toBe(false);
    expect(stateWord('waiting', reason, {}, String)).toMatchObject({
      word: 'waits for a green main of web',
      tone: 'working',
    });
  });
});

describe('actionsFor a parent whose own edits conflict with a merged task', () => {
  it('offers Resume after PARENT_TREE_CONFLICT', () => {
    expect(actionsFor('waiting', ERROR_CODES.PARENT_TREE_CONFLICT)).toEqual(['resume', 'replay', 'rebase']);
  });
});

describe('actionsFor a split run between passes', () => {
  it.each([ERROR_CODES.SUBTASKS_RUNNING, ERROR_CODES.SUBTASK_WAITING])('offers Stop and Resume while %s', (code) => {
    expect(actionsFor('waiting', code)).toEqual(['stop', 'resume', 'replay', 'rebase']);
  });
});

describe('actionsFor the codes with a next try or a limit', () => {
  it.each([ERROR_CODES.HOST_UNAVAILABLE, ERROR_CODES.CI_NOT_STARTED, ERROR_CODES.DOCKER_UNAVAILABLE])(
    'offers Stop, Resume (try now), Replay and Rebase while waiting on %s',
    (code) => {
      expect(actionsFor('waiting', code)).toEqual(['stop', 'resume', 'replay', 'rebase']);
    },
  );

  it.each([ERROR_CODES.SPEND_LIMIT, ERROR_CODES.PIPELINE_UNFIXED, REASON.loopLimit])(
    'offers Resume after a block on %s',
    (code) => {
      expect(actionsFor('waiting', code)).toEqual(['resume', 'replay', 'rebase']);
    },
  );
});

describe('actionsFor codes that did not change', () => {
  it('keeps a missing image, a lost workspace and an unknown resource resumable by a person: they end failed', () => {
    for (const code of [ERROR_CODES.IMAGE_MISSING, ERROR_CODES.WORKSPACE_LOST, ERROR_CODES.RESOURCE_UNKNOWN]) {
      expect(WAITS).not.toHaveProperty(code);
      expect(actionsFor('failed', code)).toEqual(['resume', 'replay', 'rebase']);
    }
  });

  it('lets a person say a usage limit is over: it is a timed wait', () => {
    expect(TIMED_RETRY_CODES).toContain(ERROR_CODES.RUNTIME_LIMIT);
  });

  it('keeps the runtime limit and git auth waits as they were', () => {
    expect(actionsFor('waiting', ERROR_CODES.RUNTIME_LIMIT)).toEqual(['resume', 'replay', 'rebase']);
    expect(actionsFor('waiting', ERROR_CODES.GIT_AUTH)).toEqual(['resume', 'replay', 'rebase']);
    expect(actionsFor('waiting', REASON.stalled)).toEqual(['resume', 'replay', 'rebase']);
    expect(actionsFor('waiting', 'NEEDS_ANSWERS')).toEqual(['answer', 'replay', 'rebase']);
    expect(actionsFor('failed', ERROR_CODES.STEP_FAILED)).toEqual(['resume', 'replay', 'rebase']);
  });

  it('keeps Resume and Replay on a wait for the money limit, the one a person resumes past MAX_RUN_USD', () => {
    expect(WAITS[ERROR_CODES.SPEND_LIMIT]).toEqual({ on: 'person', end: 'spend' });
    expect(actionsFor('waiting', ERROR_CODES.SPEND_LIMIT)).toEqual(['resume', 'replay', 'rebase']);
  });

  it('offers a stopped run Resume, Replay and Rebase, and a working run Stop', () => {
    expect(actionsFor('stopped', REASON.stopped)).toEqual(['resume', 'replay', 'rebase']);
    expect(actionsFor('working')).toEqual(['stop', 'replay']);
    expect(actionsFor('working', REASON.stopping)).toEqual(['stop']);
  });

  it('offers a run that waits for a place Stop and Replay while it starts, and none while it is queued', () => {
    expect(actionsFor('waiting', REASON.agentPlace)).toEqual(['stop', 'replay']);
    expect(actionsFor('waiting', REASON.serverPause)).toEqual(['stop', 'replay']);
    expect(actionsFor('waiting', REASON.queued)).toEqual([]);
  });

  it('offers a run that waits on its merge what a ready run offered, and a done run by its outcome', () => {
    expect(actionsFor('waiting', REASON.readyToMerge)).toEqual(['replay', 'rebase']);
    expect(actionsFor('waiting', REASON.mergeWatchStopped)).toEqual(['replay', 'rebase']);
    expect(actionsFor('done', null, { outcome: 'merged' })).toEqual([]);
    expect(actionsFor('done', REASON.skipped, { outcome: 'skipped' })).toEqual([]);
    expect(actionsFor('done', null, { outcome: 'closed' })).toEqual(['replay']);
  });

  it('offers a run that waits for its running step only Stop', () => {
    expect(actionsFor('working', REASON.leaving)).toEqual(['stop']);
  });

  it('offers an idle or returned run Resume, Replay and Rebase', () => {
    expect(actionsFor('waiting', null)).toEqual(['resume', 'replay', 'rebase']);
    expect(actionsFor('waiting', REASON.returned)).toEqual(['resume', 'replay', 'rebase']);
  });
});

describe('the sweep of every reason code', () => {
  /** Codes that name a state or an internal refusal, not a stop that needs a person or an automatic next try. */
  const NEITHER: readonly string[] = [
    REASON.returned,
    REASON.mergeWatchUnavailable,
    REASON.mergeWatchStopped,
    REASON.readyToMerge,
    REASON.queued,
    REASON.stopping,
    REASON.leaving,
    REASON.noCi,
    REASON.notStarted,
    REASON.skipped,
    ERROR_CODES.RUN_BUSY,
    ERROR_CODES.REVISION_CONFLICT,
    ERROR_CODES.SESSION_INCOMPATIBLE,
    ERROR_CODES.AGENT_ENDED_EARLY,
    ERROR_CODES.AGENT_LOOPING,
  ];

  it.each([...new Set([...Object.values(ERROR_CODES), ...Object.values(REASON)])])('classifies %s', (code) => {
    const listed = [code in NEEDS_PERSON, AUTO_RETRY_CODES.includes(code), NEITHER.includes(code)];
    expect(listed.filter(Boolean)).toHaveLength(1);
  });

  it('names the action a person takes for every code that needs one', () => {
    for (const action of Object.values(NEEDS_PERSON)) {
      expect(['resume', 'replay', 'rebase', 'answer']).toContain(action);
    }
  });
});

describe('actionsFor a skipped task', () => {
  it('offers no Resume, Replay or Rebase', () => {
    expect(actionsFor('done', REASON.skipped, { outcome: 'skipped' })).toEqual([]);
  });
});

describe('stateWord', () => {
  const time = (iso: string): string => `T(${iso})`;
  const word = (
    state: (typeof RUN_STATES)[number],
    reason: { code: string; message?: string; [k: string]: unknown } | null = null,
    facts = {},
  ) => stateWord(state, reason ? { message: 'why', ...reason } : null, facts, time);

  it('reads a stalled run as held by its planner', () => {
    expect(word('waiting', { code: REASON.stalled })).toMatchObject({
      word: 'Waiting for the planner',
      tone: 'working',
    });
  });

  it.each(RUN_STATES)('has a word for the state %s', (state) => {
    expect(STATE_WORDS[state].word).not.toBe('');
    expect(word(state).word).not.toMatch(/^waiting$/i);
  });

  it.each([...Object.keys(WAITS)])('reads a word for the wait %s that is never a bare step name', (code) => {
    const view = word('waiting', { code });
    expect(view.word).not.toMatch(/^(waiting|implement|plan|research|code review)$/i);
    expect(view.tone === 'person').toBe(view.word === 'Waiting for you');
  });

  it('gives every wait a row that names what it waits on and what ends it', () => {
    for (const wait of Object.values(WAITS)) {
      expect(['run', 'planner', 'person', 'merge', 'outside', 'place', 'backlog']).toContain(wait.on);
      expect(wait.end).toBeTruthy();
    }
    expect(WAITS[REASON.agentPlace]).toMatchObject({ on: 'place' });
    expect(WAITS[REASON.serverPause]).toMatchObject({ on: 'place' });
    expect(WAITS[REASON.asksPlanner]).toEqual({ on: 'planner', end: 'planner' });
    expect(WAITS[REASON.sameInput]).toMatchObject({ end: 'input' });
    expect(WAITS[REASON.waitsForMain]).toMatchObject({ end: 'main' });
    expect(WAITS[ERROR_CODES.SUBTASKS_RUNNING]).toEqual({ on: 'run', end: 'children' });
    expect(WAITS[ERROR_CODES.DISK_LOW]).toEqual({ on: 'outside', end: 'disk' });
  });

  it('reads Waiting for the host for a host that is down, as the approved picture draws it', () => {
    expect(word('waiting', { code: ERROR_CODES.HOST_UNAVAILABLE, retryAt: '2026-01-01T10:00:00Z' }).word).toBe(
      'Waiting for the host',
    );
  });

  it('reads Retrying at <time> for docker that is down', () => {
    expect(word('waiting', { code: ERROR_CODES.DOCKER_UNAVAILABLE, retryAt: '2026-01-01T10:00:00Z' }).word).toBe(
      'Retrying at T(2026-01-01T10:00:00Z)',
    );
  });

  it('reads Paused until <time> for a runtime limit', () => {
    const limit = { runtime: 'r', resumesAt: '2026-01-01T11:00:00Z' };
    expect(word('waiting', { code: ERROR_CODES.RUNTIME_LIMIT, limit }).word).toBe(
      'Paused until T(2026-01-01T11:00:00Z)',
    );
  });

  it('reads Waiting for subtasks while the subtasks work', () => {
    expect(word('waiting', { code: ERROR_CODES.SUBTASKS_RUNNING }).word).toBe('Waiting for subtasks');
  });

  it('reads the words of a running run whose agent waits for a free place, and offers Stop', () => {
    const message = 'Waiting for a free agent place (4 of 4 busy)';
    const reason = { code: REASON.agentPlace, message };
    expect(word('waiting', reason)).toMatchObject({ word: message, tone: 'working' });
    expect(needsPerson('waiting', reason)).toBe(false);
    expect(actionsFor('waiting', reason.code)).toContain('stop');
  });

  it('reads the words of a running run whose agent start waits for the server pause', () => {
    const reason = {
      code: REASON.serverPause,
      message: 'The server is about to restart; this step starts right after it.',
    };
    expect(word('waiting', reason)).toMatchObject({ word: reason.message, tone: 'working', icon: 'queued' });
  });

  it.each([ERROR_CODES.SPEND_LIMIT, ERROR_CODES.PIPELINE_UNFIXED])(
    'reads Waiting for you with the reason in the tip for the limit or stop %s',
    (code) => {
      expect(word('waiting', { code, message: 'the reason' })).toMatchObject({
        word: 'Waiting for you',
        tone: 'person',
        tip: 'the reason',
      });
    },
  );

  it('reads a loop limit the planner holds as Waiting for the planner, with the reason in the tip', () => {
    expect(word('waiting', { code: REASON.loopLimit, message: 'the reason' })).toMatchObject({
      word: 'Waiting for the planner',
      tone: 'working',
      tip: 'the reason',
    });
  });

  it('reads Failed with the error in the tip for a step that could not go on', () => {
    expect(word('failed', { code: ERROR_CODES.STEP_FAILED, message: 'the error' })).toMatchObject({
      word: 'Failed',
      tone: 'error',
      tip: 'the error',
    });
  });

  it('reads Stopped with who stopped it and what starts it again, never Failed', () => {
    const message = stoppedWords('ann');
    expect(message).toContain('ann');
    expect(message).toContain("Only a person's Resume starts it again");
    expect(message).toContain('Commits, pushes and merge requests stay');
    expect(stoppedWords()).toContain('a person');
    expect(stoppedWords(BACKLOG_PLANNER_ACTOR)).toMatch(/^Stopped by the backlog planner\. /);
    expect(word('stopped', { code: REASON.stopped, message })).toMatchObject({
      word: 'Stopped',
      tone: 'neutral',
      tip: message,
    });
  });

  it('reads a git-rule run as held by its planner, with the host message as the tip', () => {
    const reason = { code: ERROR_CODES.GIT_RULES, message: 'title must start with a ticket refuses feat: add x' };
    expect(word('waiting', reason)).toEqual({
      word: 'Waiting for the planner',
      tone: 'working',
      icon: 'working',
      tip: reason.message,
    });
    expect(needsPerson('waiting', reason)).toBe(false);
    expect(actionsFor('waiting', ERROR_CODES.GIT_RULES)).toEqual(['resume', 'replay', 'rebase']);
    expect(NEEDS_PERSON[ERROR_CODES.GIT_RULES]).toBe('resume');
  });

  it('reads Waiting for you in the person tone, and only that', () => {
    expect(word('waiting', { code: NEEDS_ANSWERS })).toMatchObject({ word: 'Waiting for you', tone: 'person' });
    expect(RUN_STATES.filter((state) => STATE_WORDS[state].tone === 'person')).toEqual(['waiting']);
    expect(word('waiting', null).tone).toBe('working');
  });

  it('says who merged and when in the tip of a merged run', () => {
    const merge = {
      merged: {
        a: { sha: 'x', by: 'ann', at: '2026-01-01T09:00:00Z', url: null },
        b: { sha: 'y', by: 'ann', at: '2026-01-01T10:00:00Z', url: null },
      },
    };
    expect(word('done', null, { merge, outcome: 'merged' })).toMatchObject({
      word: 'Merged',
      tone: 'done',
      tip: 'Merged by ann, T(2026-01-01T10:00:00Z)',
    });
  });

  it('reads Ready to merge, Queued for a subtask and Closed for a run that waits on its merge or is done', () => {
    const ready = { code: REASON.readyToMerge, message: 'Ready to merge', on: 'merge' as const };
    expect(word('waiting', ready).word).toBe('Ready to merge');
    expect(word('waiting', ready, { subtask: true, mergeWait: 'CI runs' })).toMatchObject({
      word: 'Queued to merge into the epic',
      tip: 'CI runs',
    });
    const merge = { closed: { repo: 'r', by: 'bo', at: '2026-01-01T09:00:00Z' } };
    expect(word('done', null, { merge, outcome: 'closed' })).toMatchObject({
      word: 'Closed',
      tone: 'neutral',
      tip: 'Closed by bo, T(2026-01-01T09:00:00Z)',
    });
  });

  it('says in plain words how a done run ended: merged, closed or skipped', () => {
    expect(Object.values(OUTCOME_WORDS).map((shape) => shape.word)).toEqual(['Merged', 'Closed', 'Skipped']);
    expect(word('done', null, { outcome: 'skipped' })).toMatchObject({ word: 'Skipped', tone: 'neutral' });
  });

  it('gives only the working state the working tone among the states', () => {
    expect(RUN_STATES.filter((state) => STATE_WORDS[state].tone === 'working')).toEqual(['working']);
  });
});

describe('taskStateWord', () => {
  const time = (iso: string): string => `T(${iso})`;

  it('gives a task with a running run the word of that run', () => {
    const view = taskStateWord({ status: 'running', run: { state: 'working' } }, time);

    expect(view).toMatchObject({ word: 'Working', tone: 'working', icon: 'working' });
  });

  it('gives a task whose run waits for a person the run list word', () => {
    const run = { state: 'waiting' as const, stateReason: { code: NEEDS_ANSWERS, message: 'why' } };

    expect(taskStateWord({ status: 'waiting', run }, time)).toMatchObject({ word: 'Waiting for you', tone: 'person' });
  });

  it.each(['pending', 'waiting'] as const)(
    'reads a %s task with no run as waiting to start, in the working tone',
    (status) => {
      expect(taskStateWord({ status }, time)).toEqual({
        word: 'Waiting to start',
        tone: 'working',
        icon: 'pending',
        tip: '',
      });
    },
  );

  it.each([
    ['blocked', 'Blocked', 'error'],
    ['skipped', 'Skipped', 'neutral'],
    ['merged', 'Merged', 'done'],
    ['green', 'Queued to merge into the epic', 'working'],
    ['running', 'Working', 'working'],
  ] as const)('reads a %s task with no run as %s', (status, word, tone) => {
    expect(taskStateWord({ status }, time)).toMatchObject({ word, tone, tip: '' });
  });
});

describe('needsPerson', () => {
  const reason = (code: string) => ({ code, message: 'why' });

  it('is false for a run that is idle: the server starts it', () => {
    expect(needsPerson('waiting', null)).toBe(false);
    expect(needsPerson('waiting', undefined)).toBe(false);
    expect(needsPerson('waiting', reason(REASON.returned))).toBe(false);
  });

  it('is true for a wait that only a person ends', () => {
    expect(needsPerson('waiting', reason(NEEDS_ANSWERS))).toBe(true);
    expect(needsPerson('waiting', reason(ERROR_CODES.GIT_AUTH))).toBe(true);
  });

  it('is false for a wait its planner holds, which a person does not need to act on yet', () => {
    expect(needsPerson('waiting', reason(REASON.stalled))).toBe(false);
    expect(needsPerson('waiting', reason(ERROR_CODES.GIT_RULES))).toBe(false);
  });

  it('is false for a wait the server ends by itself', () => {
    for (const code of [ERROR_CODES.RUNTIME_LIMIT, ERROR_CODES.HOST_UNAVAILABLE, ERROR_CODES.SUBTASKS_RUNNING]) {
      expect(needsPerson('waiting', reason(code))).toBe(false);
    }
  });

  it('is false in every state but waiting, whatever the code', () => {
    for (const state of RUN_STATES.filter((item) => item !== 'waiting')) {
      expect(needsPerson(state, reason(NEEDS_ANSWERS))).toBe(false);
    }
  });
});

describe('actionsFor a rebase conflict that waits on a person', () => {
  it('offers only Replay without the parked-conflict fact', () => {
    expect(actionsFor('waiting', ERROR_CODES.REBASE_CONFLICT)).toEqual(['replay', 'rebase']);
    expect(actionsFor('waiting', ERROR_CODES.REBASE_CONFLICT, { parkedConflict: false })).toEqual(['replay', 'rebase']);
  });

  it('offers Resume and Replay when the conflict is parked for implement', () => {
    expect(actionsFor('waiting', ERROR_CODES.REBASE_CONFLICT, { parkedConflict: true })).toEqual([
      'resume',
      'replay',
      'rebase',
    ]);
  });

  it('ignores the fact for a wait of another code', () => {
    expect(actionsFor('waiting', ERROR_CODES.GIT_AUTH, { parkedConflict: true })).toEqual([
      'resume',
      'replay',
      'rebase',
    ]);
  });
});
