import { actionsFor } from '../../../contract/commands/run-actions';
import { FAILED_ENDS, WAITS } from '../../../contract/states/waits';
import { WAIT_SENTENCES, failedSentence, waitSentence } from './wait-sentences';

const ACTION_WORDS = { resume: 'Resume', replay: 'Retry' } as const;

describe('the sentence of a wait', () => {
  it.each(Object.keys(WAITS))('%s has its own non-empty sentence from a stored reason', (code) => {
    expect(WAIT_SENTENCES[code]).toBeDefined();
    expect(waitSentence({ code, message: 'the stored words' })?.trim()).toBeTruthy();
  });

  it.each(Object.keys(WAITS).filter((code) => WAITS[code]?.on === 'person'))(
    '%s, a wait on a person, never says the run goes on by itself',
    (code) => {
      expect(waitSentence({ code, message: 'x' })).not.toContain('by itself');
    },
  );

  it('has no entry for a code that is not a wait', () => {
    const own = (code: string) => Object.hasOwn(WAITS, code) || FAILED_ENDS.includes(code);
    expect(Object.keys(WAIT_SENTENCES).filter((code) => !own(code))).toEqual([]);
    expect(waitSentence({ code: 'CHECK_FAILED', message: 'x' })).toBeNull();
  });

  describe('of a failed end', () => {
    it.each(FAILED_ENDS)('%s has its own sentence that says its planner has the run', (code) => {
      const said = failedSentence({ code, message: 'x' });
      expect(said).toContain('Its planner has the run');
      expect(FAILED_ENDS.filter((other) => failedSentence({ code: other, message: 'x' }) === said)).toEqual([code]);
    });

    it.each(FAILED_ENDS)('%s names an action its failed run is offered', (code) => {
      const offered = actionsFor('failed', code, {});
      const said = failedSentence({ code, message: 'x' });
      const named = Object.entries(ACTION_WORDS).filter(([, word]) => said.includes(word));
      expect(named.length).toBeGreaterThan(0);
      expect(named.every(([action]) => offered.includes(action as 'resume' | 'replay'))).toBe(true);
    });

    it('says the cause is outside the change only for the codes that settle it', () => {
      const outside = FAILED_ENDS.filter((code) => failedSentence({ code, message: 'x' }).includes('outside'));
      expect(outside).toEqual(['INPUT_MISSING', 'IMAGE_MISSING', 'WORKSPACE_LOST']);
    });

    it('reads a missing or unknown code as a failed step', () => {
      expect(failedSentence(null)).toBe(failedSentence({ code: 'STEP_FAILED', message: 'x' }));
      expect(failedSentence({ code: 'OLD_CODE', message: 'x' })).toBe(failedSentence(null));
    });
  });

  it('names the tasks a run waits for, and keeps the main wording with none', () => {
    expect(waitSentence({ code: 'WAITS_FOR_MAIN', message: 'm' }, ['f1', 'f2'])).toBe(
      'It waits for the tasks f1, f2 to merge. It goes on by itself once they have merged, rebased onto the new main, and needs nothing from you.',
    );
    expect(waitSentence({ code: 'WAITS_FOR_MAIN', message: 'm' })).toBe(
      'It waits for the main run to finish and goes on by itself.',
    );
  });

  it('says what the run waits for and whether it goes on by itself or needs the person', () => {
    expect(waitSentence({ code: 'HOST_UNAVAILABLE', message: 'x' })).toBe(
      'It waits for the code host to answer and tries again by itself.',
    );
    expect(waitSentence({ code: 'NEEDS_ANSWERS', message: 'x' })).toBe('It waits for you to answer its question.');
  });

  it('names the sibling a part waits for and says it goes on by itself', () => {
    expect(waitSentence({ code: 'SUBTASK_WAITING', message: 'waiting for Alpha (the policy)' })).toBe(
      'Waiting for Alpha (the policy). It goes on by itself once that task merges.',
    );
  });

  it('gives the stored message for a wait that names its holder', () => {
    expect(waitSentence({ code: 'CI_NOT_RUN', message: 'No CI. The planner holds it.' })).toBe(
      'No CI. The planner holds it.',
    );
  });
});
