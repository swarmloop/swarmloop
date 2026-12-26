import { WAITS } from '../../../contract/states/waits';
import { WAIT_SENTENCES, waitSentence } from './wait-sentences';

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
    expect(Object.keys(WAIT_SENTENCES).filter((code) => !Object.hasOwn(WAITS, code))).toEqual([]);
    expect(waitSentence({ code: 'CHECK_FAILED', message: 'x' })).toBeNull();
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
