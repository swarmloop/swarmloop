import { ERROR_CODES } from '../reasons/error-codes';
import { resumeEffect } from './state-words';
import { WAITS, movesOnlyByPerson } from './waits';

describe('resumeEffect', () => {
  it('says what Resume does for a host that is tried again', () => {
    expect(resumeEffect(ERROR_CODES.HOST_UNAVAILABLE)).toBe(
      'Resume starts the step again now instead of waiting for its next try.',
    );
  });

  it('gives a sentence for every wait that a person is not the only one to end', () => {
    const codes = Object.keys(WAITS).filter((code) => !movesOnlyByPerson(code));
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) expect(resumeEffect(code)).toMatch(/^Resume .+\.$/);
  });

  it('says a held wait is taken from its planner', () => {
    expect(resumeEffect(ERROR_CODES.GIT_RULES)).toContain('planner');
  });
});
