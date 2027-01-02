import {
  assertKey,
  autoContinues,
  continues,
  continuesSameStep,
  countedVisits,
  failedAttemptLaunches,
  failedLaunches,
  isPartId,
  lastVisitStatus,
  loopMark,
  nextStep,
  normalizePhases,
  returnedVisits,
  PART_ID_MAX_LENGTH,
  RUN_KEY_MAX_LENGTH,
  settle,
  subtaskKey,
  returnedStatus,
  visitStatus,
} from './pipeline-result';
import { PHASES } from '../../contract/steps/steps';

describe('visitStatus', () => {
  it('marks a finished success done and keeps a real pause waiting', () => {
    expect(visitStatus('ok')).toBe('done');
    expect(visitStatus('waiting')).toBe('waiting');
    expect(visitStatus('failed')).toBe('failed');
    expect(visitStatus('stopped')).toBe('killed');
  });
});

describe('continuesSameStep', () => {
  it('lets only the run recorded running on the same step continue', () => {
    expect(continuesSameStep('running', 'implement', 'implement')).toBe(true);
    expect(continuesSameStep('waiting', 'research', 'research')).toBe(false);
    expect(continuesSameStep('failed', 'implement', 'implement')).toBe(false);
    expect(continuesSameStep('running', 'implement', 'plan')).toBe(false);
  });
});

describe('phases', () => {
  it('keeps every phase when none are named and always keeps planning', () => {
    expect(normalizePhases()).toEqual([...PHASES]);
    expect(() => normalizePhases(['qa'])).toThrow('qa is not a phase');
    expect(normalizePhases(['ci', 'merge-request'])).toEqual(['planning', 'ci']);
    expect(() => normalizePhases(['nope'])).toThrow('nope is not a phase');
  });

  it('skips steps whose phase is off and lands on done after the last selected phase', () => {
    const selected = ['planning', 'code-review'] as const;
    expect(nextStep('requirements')).toBe('prepare');
    expect(nextStep('plan-improve', selected)).toBe('code-review');
    expect(nextStep('prepare', selected)).toBe('research');
    expect(nextStep('plan-improve')).toBe('branch');
    expect(nextStep('implement-improve')).toBe('checks');
    expect(nextStep('implement-improve', ['planning', 'implementation', 'code-review'])).toBe('code-review');
    expect(nextStep('implement-improve', ['planning', 'implementation'])).toBe('done');
    expect(nextStep('implement-improve', ['planning', 'implementation', 'checks'])).toBe('checks');
    expect(nextStep('branch')).toBe('implement');
    expect(nextStep('plan-improve', normalizePhases(['planning']))).toBe('done');
    expect(nextStep('code-review', selected)).toBe('done');
    expect(settle('plan-improve', 'running', 'plan-improve', 'ok', undefined, selected)).toEqual({
      currentStep: 'code-review',
      status: 'waiting',
    });
    expect(settle('code-review', 'running', 'code-review', 'ok', undefined, selected)).toEqual({
      currentStep: 'done',
      status: 'done',
    });
  });
});

describe('continues', () => {
  it('follows a step that advanced and stops on a pause', () => {
    expect(continues('prepare', { status: 'waiting', currentStep: 'research' })).toBe('research');
    expect(continues('research', { status: 'waiting', currentStep: 'research' })).toBeNull();
    expect(continues('pipeline', { status: 'failed', currentStep: 'implement' })).toBeNull();
    expect(continues('merge-request', { status: 'waiting', currentStep: 'pipeline' })).toBe('pipeline');
    expect(continues('pipeline', { status: 'done', currentStep: 'done' })).toBeNull();
    expect(nextStep('code-review')).toBe('commit');
    expect(nextStep('commit')).toBe('merge-request');
    expect(nextStep('merge-request')).toBe('pipeline');
    expect(nextStep('pipeline')).toBe('done');
    expect(nextStep('pipeline', ['planning', 'ci'])).toBe('done');
    expect(continues('merge-request', null)).toBeNull();
  });

  it('runs a step again when it jumped to itself, and stops when it only paused', () => {
    const run = { status: 'waiting', currentStep: 'plan-improve' };
    expect(continues('plan-improve', run, 'done')).toBe('plan-improve');
    expect(continues('plan-improve', run, 'waiting')).toBeNull();
    expect(continues('plan-improve', run)).toBeNull();
    expect(continues('plan-improve', { status: 'done', currentStep: 'done' }, 'done')).toBeNull();
  });

  it('reads the newest visit of a step', () => {
    const stats = [
      { step: 'plan', status: 'done' },
      { step: 'plan-improve', status: 'waiting' },
      { step: 'plan-improve', status: 'done' },
      { step: 'branch', status: 'failed' },
    ];
    expect(lastVisitStatus(stats, 'plan-improve')).toBe('done');
    expect(lastVisitStatus(stats, 'implement')).toBeNull();
  });

  it('lets the third looping visit run and does not auto-start a fourth', () => {
    const run = { status: 'waiting' as const, currentStep: 'code-review' };
    expect(autoContinues('implement-improve', run, 2, 3)).toBe('code-review');
    expect(autoContinues('implement-improve', run, 3, 3)).toBeNull();
    expect(autoContinues('commit', { status: 'waiting', currentStep: 'pipeline' }, 3, 3)).toBeNull();
    expect(autoContinues('code-review', { status: 'waiting', currentStep: 'commit' }, 3, 3)).toBe('commit');
  });

  it('counts loop visits after a manual mark and ignores the earlier ones', () => {
    const stats = [
      { id: 9, step: 'code-review-requirements' },
      { id: 10, step: 'code-review' },
      { id: 11, step: 'code-review-requirements' },
      { id: 12, step: 'code-review' },
      { id: 13, step: 'code-review-requirements' },
      { id: 14, step: 'code-review' },
      { id: 15, step: 'code-review-requirements' },
      { id: 16, step: 'code-review' },
    ];
    expect(loopMark('12\n')).toBe(12);
    expect(loopMark(null)).toBe(0);
    expect(countedVisits(stats, 'code-review', 12)).toBe(2);
    expect(countedVisits(stats, 'code-review', 0)).toBe(4);
  });

  /** Rounds that each asked the planner: a reviewer's row, the visit that ran it, then the visit that only took the answer. */
  const asking = (rounds: number) =>
    Array.from({ length: rounds }).flatMap((_, round) => [
      { id: 3 * round + 1, step: 'code-review-requirements' },
      { id: 3 * round + 2, step: 'code-review' },
      { id: 3 * round + 3, step: 'code-review' },
    ]);

  it('counts a code-review visit only when it ran a reviewer, so the limit comes at the tenth round', () => {
    const run = { status: 'waiting' as const, currentStep: 'code-review' };
    expect(countedVisits(asking(10), 'code-review', 0)).toBe(10);
    expect(autoContinues('implement-improve', run, countedVisits(asking(5), 'code-review', 0), 10)).toBe('code-review');
    expect(autoContinues('implement-improve', run, countedVisits(asking(10), 'code-review', 0), 10)).toBeNull();
  });

  it('does not count a code-review visit that ran no reviewer, such as the report alone', () => {
    const stats = [
      { id: 1, step: 'code-review-requirements' },
      { id: 2, step: 'code-review' },
      { id: 3, step: 'code-review-report' },
      { id: 4, step: 'code-review' },
    ];
    expect(countedVisits(stats, 'code-review', 0)).toBe(1);
  });

  it('counts a failed visit that was recorded as the mark', () => {
    const stats = [
      { id: 4, step: 'code-review', status: 'done' },
      { id: 9, step: 'implement', status: 'failed' },
      { id: 10, step: 'code-review', status: 'failed' },
    ];
    expect(failedLaunches(stats, 'code-review', 10)).toBe(1);
    expect(failedLaunches(stats, 'code-review', 4)).toBe(1);
    expect(failedLaunches(stats, 'implement', 9)).toBe(1);
    expect(failedLaunches(stats, 'code-review', 11)).toBe(0);
  });

  describe('failedAttemptLaunches', () => {
    const visit = (id: number, attemptId: string | null, step = 'implement', status = 'failed') => ({
      id,
      step,
      status,
      attemptId,
    });

    it('counts a dead attempt whose visit is stored once', () => {
      expect(failedAttemptLaunches([visit(1, 'a1')], 'implement', 0, 'a1')).toBe(1);
    });

    it('counts a dead attempt whose visit is not stored yet', () => {
      expect(failedAttemptLaunches([], 'implement', 0, 'a1')).toBe(1);
    });

    it('counts two attempts', () => {
      expect(failedAttemptLaunches([visit(1, 'a1'), visit(2, 'a2')], 'implement', 0, 'a2')).toBe(2);
      expect(failedAttemptLaunches([visit(1, 'a1')], 'implement', 0, 'a2')).toBe(2);
    });

    it('ignores a visit below the mark, another step and a visit that did not fail', () => {
      const stats = [
        visit(1, 'a1'),
        visit(5, 'a2', 'code-review'),
        visit(6, 'a3', 'implement', 'done'),
        visit(7, null),
      ];
      expect(failedAttemptLaunches(stats, 'implement', 3, 'a4')).toBe(1);
    });
  });
});

describe('assertKey', () => {
  it('accepts a part of a slug, ticket or session run, and the keys it accepted before', () => {
    const slug39 = 'a'.repeat(39);
    for (const key of [
      'epic-conflict-implement-mwu2hcx3-implement-conflict',
      'epic-conflict-implement-mwu2hcx3-main-move-and-stored-block',
      `${slug39}-mwu2hcx3-${'b'.repeat(41)}`,
      `${'a'.repeat(49)}-${'b'.repeat(PART_ID_MAX_LENGTH)}`,
      'every-operation-has-a-query-budget-my1wbtzi-backlog-pass-snapshot',
      'ABC-12-main-move-and-stored-block',
      'ABC-12--2-part',
      'ABC-12',
      'run-mwu2hcx3',
      'ABC-12--2',
      'fix-login--3',
    ]) {
      expect(() => assertKey(key)).not.toThrow();
    }
  });

  it('refuses a part id that is too long, upper case or has an underscore, and the keys it refused before', () => {
    for (const key of [
      `epic-conflict-implement-mwu2hcx3-${'a'.repeat(42)}`,
      `${'a'.repeat(50)}-${'b'.repeat(41)}`,
      'epic-x-mwu2hcx3-Main-move',
      'epic-x-mwu2hcx3-main_move',
      'a',
      '',
      'abc_def',
      'ABC-12--0',
    ]) {
      expect(() => assertKey(key)).toThrow('is not a run id');
    }
  });
});

describe('RUN_KEY_MAX_LENGTH', () => {
  it('is the length of the longest key assertKey accepts', () => {
    const longest = `${'a'.repeat(49)}-${'b'.repeat(PART_ID_MAX_LENGTH)}`;
    expect(RUN_KEY_MAX_LENGTH).toBe(91);
    expect(longest).toHaveLength(RUN_KEY_MAX_LENGTH);
    expect(() => assertKey(longest)).not.toThrow();
  });
});

describe('isPartId', () => {
  it('takes up to 41 lowercase letters, digits and dashes, not starting with a dash', () => {
    expect(isPartId('a'.repeat(41))).toBe(true);
    for (const id of ['Main_Move', 'a'.repeat(42), '-a', '']) {
      expect(isPartId(id)).toBe(false);
    }
  });
});

describe('subtaskKey', () => {
  it('joins a parent key and a part id into a key assertKey accepts', () => {
    const key = subtaskKey('epic-conflict-implement-mwu2hcx3', 'main-move-and-stored-block');
    expect(key).toBe('epic-conflict-implement-mwu2hcx3-main-move-and-stored-block');
    expect(() => assertKey(key)).not.toThrow();
  });
});

describe('returnedStatus', () => {
  it('stores a waiting visit that sent work back as returned, and keeps every other word', () => {
    expect(returnedStatus('waiting', 'waiting', 'implement')).toBe('returned');
    expect(returnedStatus('waiting', 'waiting')).toBe('waiting');
    expect(returnedStatus('done', 'ok', 'implement')).toBe('done');
    expect(returnedStatus('failed', 'failed', 'implement')).toBe('failed');
    expect(returnedStatus('killed', 'stopped', 'implement')).toBe('killed');
  });
});

describe('returnedVisits', () => {
  const visit = (id: number, step: string, status: string) => ({ id, step, status });

  it('counts the visits of the step after the mark that sent work back, not the ones that went on', () => {
    const stats = [
      visit(1, 'commit', 'returned'),
      visit(2, 'commit', 'done'),
      visit(3, 'commit', 'returned'),
      visit(4, 'checks', 'returned'),
      visit(5, 'commit', 'returned'),
    ];
    expect(returnedVisits(stats, 'commit', 0)).toBe(3);
    expect(returnedVisits(stats, 'commit', 3)).toBe(1);
  });
});
