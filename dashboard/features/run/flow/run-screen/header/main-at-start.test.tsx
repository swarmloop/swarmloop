import { describe, expect, it } from 'vitest';
import { mainAtStartDetail, redMain } from './main-at-start';

describe('mainAtStartDetail', () => {
  it('says each state of main in plain words, one line per repository', () => {
    expect(
      mainAtStartDetail([
        { repository: 'a', state: 'red' },
        { repository: 'b', state: 'pending' },
        { repository: 'c', state: 'green' },
        { repository: 'd', state: 'none' },
        { repository: 'e', state: 'unreadable' },
      ]),
    ).toEqual([
      'main of a was red at the start',
      'main of b had CI running at the start',
      'main of c was green at the start',
      'main of d had no CI at the start',
      'main of e could not be read at the start',
    ]);
  });

  it('has no line without a reading', () => {
    expect(mainAtStartDetail(undefined)).toEqual([]);
  });
});

describe('redMain', () => {
  it('is true when any repository was red at the start', () => {
    expect(
      redMain([
        { repository: 'a', state: 'green' },
        { repository: 'b', state: 'red' },
      ]),
    ).toBe(true);
  });

  it('is false when none was red or there is no reading', () => {
    expect(redMain([{ repository: 'a', state: 'green' }])).toBe(false);
    expect(redMain(undefined)).toBe(false);
  });
});
