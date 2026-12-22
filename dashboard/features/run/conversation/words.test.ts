import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '@contract/reasons/reason-words';
import { flowView } from '../../../test/fixtures/fixtures';
import { localTime } from '../../../lib/format/format';
import { type AgentTalk, isLong, limitWaitSentence, plainText, talkSentence, waitsForPerson } from './words';

const waiting = (code: string, extra: object = {}) =>
  flowView({ state: 'waiting', stateReason: { code, message: 'm', ...extra } });

describe('waitsForPerson', () => {
  it.each([
    ['a failed run', flowView({ state: 'failed' })],
    ['a stopped run', flowView({ state: 'stopped' })],
    ['a run held by its planner on a loop limit', waiting(REASON.loopLimit)],
    ['a run held by its planner on git rules', waiting(ERROR_CODES.GIT_RULES)],
    ['a run held by its planner on a stall', waiting(REASON.stalled)],
    ['a run a planner passed on to a person', waiting(REASON.passedOn)],
    ['a part that is blocked', waiting(ERROR_CODES.SUBTASK_BLOCKED)],
    ['a run waiting for git access', waiting(ERROR_CODES.GIT_AUTH)],
    ['a run waiting for a usage limit with no end time', waiting(ERROR_CODES.RUNTIME_LIMIT)],
  ])('is true for %s', (_name, flow) => {
    expect(waitsForPerson(flow)).toBe(true);
  });

  it.each([
    ['a working run', flowView({ state: 'working' })],
    ['a run that waits on its parts', waiting(ERROR_CODES.SUBTASKS_RUNNING)],
    [
      'a run waiting for a usage limit with an end time',
      waiting(ERROR_CODES.RUNTIME_LIMIT, {
        limit: { runtime: 'claude', resumesAt: '2026-11-15T10:00:00.000Z' },
      }),
    ],
    ['a run that waits for an answer', waiting(NEEDS_ANSWERS)],
    ['a run returned to a step', waiting(REASON.returned)],
  ])('is false for %s', (_name, flow) => {
    expect(waitsForPerson(flow)).toBe(false);
  });
});

describe('talkSentence', () => {
  const talk: AgentTalk = {
    key: 'talk-1',
    role: 'talk',
    at: '2026-11-15T10:00:00.000Z',
    who: 'Implement',
    to: 'the planner',
    asked: 'Which pagination to keep?',
  };

  it('says who asked whom what, and that the planner passed it on with its answer', () => {
    expect(talkSentence({ ...talk, answered: 'cursor', escalated: true })).toBe(
      'Implement asked the planner: Which pagination to keep; the planner passed it on to you; the answer was: cursor.',
    );
  });

  it('says the question with no answer yet', () => {
    expect(talkSentence(talk)).toBe('Implement asked the planner: Which pagination to keep.');
  });
});

describe('limitWaitSentence', () => {
  it('says the usage limit the run waits for and the local time it goes on', () => {
    const resumesAt = '2026-11-15T10:00:00.000Z';
    const flow = flowView({
      state: 'waiting',
      stateReason: { code: ERROR_CODES.RUNTIME_LIMIT, message: 'm', limit: { runtime: 'claude', resumesAt } },
    });
    expect(limitWaitSentence(flow)).toBe(
      `Waiting for the claude usage limit. The run goes on at ${localTime(resumesAt)}.`,
    );
  });

  it('gives no line for a run that waits for another reason', () => {
    expect(limitWaitSentence(waiting(ERROR_CODES.GIT_AUTH))).toBeNull();
  });
});

describe('plainText', () => {
  it('drops the error code in front of a line', () => {
    expect(plainText('PIPELINE_UNFIXED: the job failed twice')).toBe('the job failed twice');
  });

  it('shows an ISO time as a local time', () => {
    const iso = '2026-11-15T10:00:00.000Z';
    expect(plainText(`stopped at ${iso}`)).toBe(`stopped at ${localTime(iso)}`);
  });
});

describe('isLong', () => {
  it('is false up to twelve lines and true from thirteen', () => {
    expect(isLong(Array(12).fill('line').join('\n'))).toBe(false);
    expect(isLong(Array(13).fill('line').join('\n'))).toBe(true);
  });
});
