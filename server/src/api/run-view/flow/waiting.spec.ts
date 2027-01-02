import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import { stateColumns } from '../../../history/run-state';
import { HELD_ACTION, reasonText } from '../../../steps/contract/route';
import { failure, reason, resumeState, sentence } from './waiting';

const HELD = `m. ${HELD_ACTION}`;
const HELD_CODES: string[] = [
  ERROR_CODES.GIT_RULES,
  ERROR_CODES.PARENT_TREE_CONFLICT,
  ERROR_CODES.BRANCH_IN_USE,
  ERROR_CODES.BRANCH_DIVERGED,
  ERROR_CODES.CI_NOT_RUN,
  ERROR_CODES.TEST_FLAKY,
  REASON.ciLogUnavailable,
  REASON.ciTimeout,
  REASON.stalled,
  REASON.didNotFit,
];

const run = (status: string, step: string, code: string, extra: object = {}): RunEntity =>
  ({
    ...stateColumns(
      { currentStep: step, ownerInstance: null, activeAttempt: null },
      { status, reason: { code, message: reasonText(code, 'm'), ...extra } },
    ),
  }) as RunEntity;
const say = (entity: RunEntity): string => sentence(entity, [], [], [], 3);

describe('a code-review loop at its limit', () => {
  /** Rounds that each ran a reviewer and then asked the planner: the reviewer's row, the visit that ran it, the visit that took the answer. */
  const rounds = (count: number): StepStatEntity[] =>
    Array.from({ length: count }).flatMap((_, round) => [
      { id: 3 * round + 1, step: 'code-review-requirements', killReason: null },
      { id: 3 * round + 2, step: 'code-review', killReason: null },
      { id: 3 * round + 3, step: 'code-review', killReason: null },
    ]) as StepStatEntity[];
  const waiting = {
    ...stateColumns(
      { currentStep: 'code-review', ownerInstance: null, activeAttempt: null },
      { status: 'waiting', reason: null },
    ),
  } as RunEntity;

  it('says the retries stopped at the tenth round, and not at the fifth', () => {
    expect(sentence(waiting, [], [], rounds(5), 10)).not.toContain('Automatic retries stopped');
    expect(sentence(waiting, [], [], rounds(10), 10)).toContain('Automatic retries stopped after 10 attempts');
  });
});

describe('a run its planner holds', () => {
  describe.each(['implement', 'pipeline'])('on the %s step', (step) => {
    it.each(HELD_CODES)('says its planner holds a %s wait, and never a person or a retry stop', (code) => {
      const said = say(run('waiting', step, code));
      expect(said.startsWith(HELD)).toBe(true);
      expect(said.split(HELD_ACTION)).toHaveLength(2);
      expect(said).not.toContain('waits for a person');
      expect(said).not.toContain('Automatic retries stopped');
    });
  });

  it('says a loop limit block is held by the planner and still says the retries stopped', () => {
    expect(say(run('waiting', 'plan', 'LOOP_LIMIT'))).toBe(
      `${HELD} Automatic retries stopped after 3 attempts. Resume starts another.`,
    );
  });

  it('says a did-not-fit wait is held, with no agent-call budget text from an old run', () => {
    const said = say(run('waiting', 'implement', 'DID_NOT_FIT'));
    expect(said).not.toContain('agent-call budget');
    expect(said).toBe(`${HELD} Resume tries the step again; the reason below says what stopped it.`);
  });

  it('follows the actions for its Resume state: ready when Resume is offered, blocked when only Replay is', () => {
    expect(resumeState(run('waiting', 'implement', 'GIT_RULES'), [])).toBe('ready');
    expect(resumeState(run('waiting', 'implement', 'REBASE_CONFLICT'), [], { parkedConflict: false })).toBe('blocked');
  });

  it('gives a failed run the sentence of its end, and a failed step to a code that is no end', () => {
    expect(say(run('failed', 'implement', 'IMAGE_MISSING'))).toContain('The image the step needs is missing');
    expect(say(run('failed', 'implement', 'GIT_RULES'))).toContain('The step failed.');
    expect(say(run('failed', 'checks', 'CHECK_FAILED'))).toContain('A required check failed again');
  });
});

describe('a part whose picture went up', () => {
  it('names the holder of the record entry that lists no question, as the part holds no question of its own', () => {
    const part = { ...run('waiting', 'implement', REASON.asksPlanner), parentRunId: 1 } as RunEntity;
    const record = [{ line: 'Picture?', questions: [], holder: 'backlog' }];
    const documents = [{ kind: 'question_record', body: JSON.stringify(record) }] as DocumentEntity[];
    expect(sentence(part, [], documents, [], 3)).toBe("The backlog's planner has this part's question.");
  });
});

describe('a part that is blocked', () => {
  it('reads as a blocked part that its planner holds, with the next step the actions give', () => {
    expect(say(run('waiting', 'implement', 'SUBTASK_BLOCKED'))).toBe(
      'A part of this run is blocked, and its planner holds the part. Resume tries the step again.',
    );
  });
});

describe('a part that waits for a sibling', () => {
  it('names the sibling by its title', () => {
    const part = {
      ...run('waiting', 'implement', 'SUBTASK_WAITING', { message: 'waiting for Writers (the policy)' }),
      parentRunId: 9,
    } as RunEntity;
    expect(say(part)).toBe('Waiting for Writers (the policy). It goes on by itself once that task merges.');
  });
});

describe('a stop a planner passed on', () => {
  const passed = (message: string): RunEntity => run('waiting', 'pipeline', 'PASSED_ON', { message });

  it('says the planner passed the run on to a person, who acts once the cause is fixed', () => {
    expect(say(passed('Pick the other branch'))).toBe(
      'The planner passed this run on to you. Its reason is below; once the cause is fixed, Resume tries the step again.',
    );
    expect(resumeState(passed('Pick the other branch'), [])).toBe('ready');
  });

  it("shows the planner's reason first, then the log of its step", () => {
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [{ stepStatId: 2, kind: 'pipeline_log', body: 'result: fail\njob: test' }] as DocumentEntity[];
    expect(reason(passed('Pick the other branch'), documents, stats)).toBe(
      'Pick the other branch\nresult: fail\njob: test',
    );
  });

  it("shows only the planner's reason when its step has no log", () => {
    expect(reason(passed('Pick the other branch'), [], [])).toBe('Pick the other branch');
  });
});

describe('a stored spend note after a returned visit', () => {
  const run = { key: 'r', currentStep: 'research', status: 'waiting' } as RunEntity;
  const note = [{ kind: 'spend', body: 'r is over the spend limit. research was not started\n' }] as DocumentEntity[];

  it('gives way to the normal sentence as it does after a waiting visit', () => {
    const returned = [{ id: 1, step: 'research', status: 'returned' }] as StepStatEntity[];
    const waited = [{ id: 1, step: 'research', status: 'waiting' }] as StepStatEntity[];
    expect(sentence(run, [], note, returned, 3)).toBe(sentence(run, [], note, waited, 3));
  });
});

describe('the line of a failed run', () => {
  const failed = (message: string): RunEntity => run('failed', 'pipeline', 'STEP_FAILED', { message });
  const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
  const log = (lines: number): DocumentEntity[] =>
    [
      { stepStatId: 2, kind: 'pipeline_log', body: Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n') },
    ] as DocumentEntity[];

  it('gives the first line of an old long reason and counts the lines it leaves out', () => {
    const long = 'pipeline step failed: 2 jobs failed\nresult: fail\njob: unit\nstack';
    expect(failure(failed(long), [], stats)).toEqual({ line: 'pipeline step failed: 2 jobs failed', leftOut: 3 });
    expect(reason(failed(long), [], stats)).toBeNull();
  });

  it('counts the lines of a long step log beside a one-line reason', () => {
    expect(failure(failed('pipeline step failed: x'), log(50), stats)).toEqual({
      line: 'pipeline step failed: x',
      leftOut: 49,
    });
  });

  it('is absent for a run that did not fail, and a passed-on run keeps its log', () => {
    const passed = run('waiting', 'pipeline', 'PASSED_ON', { message: 'Pick the other branch' });
    expect(failure(passed, log(3), stats)).toBeUndefined();
    expect(reason(passed, log(3), stats)).toContain('line 2');
  });
});
