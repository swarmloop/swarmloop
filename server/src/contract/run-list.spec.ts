import { isListedDone } from './run-list';

describe('isListedDone', () => {
  const ready = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };

  it('lists a done run, and a run whose work is done and waits on its merge', () => {
    expect(isListedDone('done', null)).toBe(true);
    expect(isListedDone('waiting', ready)).toBe(true);
  });

  it('leaves every run that is still going, stopped or failed in the active part', () => {
    expect(isListedDone('working', null)).toBe(false);
    expect(isListedDone('waiting', { code: 'NEEDS_ANSWERS', message: 'x', on: 'person' })).toBe(false);
    expect(isListedDone('waiting', null)).toBe(false);
    expect(isListedDone('stopped', null)).toBe(false);
    expect(isListedDone('failed', null)).toBe(false);
  });
});
