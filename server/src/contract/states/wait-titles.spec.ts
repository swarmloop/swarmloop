import { FAILED_ENDS, WAITS } from './waits';
import { WAIT_TITLES, failedTitle, waitTitle } from './wait-titles';

describe('the title of a wait', () => {
  it.each(Object.keys(WAITS))('%s has its own title', (code) => {
    expect(waitTitle(code)?.trim()).toBeTruthy();
  });

  it('has no entry for a code that is not a wait', () => {
    const own = (code: string) => Object.hasOwn(WAITS, code) || FAILED_ENDS.includes(code);
    expect(Object.keys(WAIT_TITLES).filter((code) => !own(code))).toEqual([]);
    expect(waitTitle('CHECK_FAILED')).toBeNull();
  });

  it.each(FAILED_ENDS)('the failed end %s has a title of its own', (code) => {
    expect(failedTitle(code).trim()).toBeTruthy();
    expect(FAILED_ENDS.filter((other) => failedTitle(other) === failedTitle(code))).toEqual([code]);
  });

  it('reads a failed run with no code, or an old one, as a failed step', () => {
    expect(failedTitle(undefined)).toBe('The step failed');
    expect(failedTitle('OLD_CODE')).toBe('The step failed');
  });

  it('says a run waits for a task when tasks are awaited', () => {
    expect(waitTitle('WAITS_FOR_MAIN', true)).toBe('Waits for a task');
    expect(waitTitle('WAITS_FOR_MAIN')).toBe('Waits for the main run');
  });

  it('names what a model limit, Docker and a usage limit wait for, not the host', () => {
    expect(waitTitle('RUNTIME_LIMIT')).toBe('Waits for its agent');
    expect(waitTitle('DOCKER_UNAVAILABLE')).toBe('Waits for Docker');
    expect(waitTitle('HOST_UNAVAILABLE')).toBe('Waits for the code host');
  });
});
