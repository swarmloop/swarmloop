import { WAITS } from './waits';
import { WAIT_TITLES, waitTitle } from './wait-titles';

describe('the title of a wait', () => {
  it.each(Object.keys(WAITS))('%s has its own title', (code) => {
    expect(waitTitle(code)?.trim()).toBeTruthy();
  });

  it('has no entry for a code that is not a wait', () => {
    expect(Object.keys(WAIT_TITLES).filter((code) => !Object.hasOwn(WAITS, code))).toEqual([]);
    expect(waitTitle('CHECK_FAILED')).toBeNull();
  });

  it('names what a model limit, Docker and a usage limit wait for, not the host', () => {
    expect(waitTitle('RUNTIME_LIMIT')).toBe('Waits for its agent');
    expect(waitTitle('DOCKER_UNAVAILABLE')).toBe('Waits for Docker');
    expect(waitTitle('HOST_UNAVAILABLE')).toBe('Waits for the code host');
  });
});
