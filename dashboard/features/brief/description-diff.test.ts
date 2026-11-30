import { describe, expect, it } from 'vitest';
import { descriptionDiff } from './description-diff';

describe('descriptionDiff', () => {
  it('gives one removed and one added line for an edited line', () => {
    expect(descriptionDiff('one\ntwo\nthree', 'one\n2\nthree')).toEqual([
      { kind: 'removed', text: 'two' },
      { kind: 'added', text: '2' },
    ]);
  });

  it('gives only added lines for an addition', () => {
    expect(descriptionDiff('one', 'one\ntwo')).toEqual([{ kind: 'added', text: 'two' }]);
    expect(descriptionDiff('', 'one')).toEqual([{ kind: 'added', text: 'one' }]);
  });

  it('gives only removed lines for a removal', () => {
    expect(descriptionDiff('one\ntwo\nthree', 'one\nthree')).toEqual([{ kind: 'removed', text: 'two' }]);
    expect(descriptionDiff('one', '')).toEqual([{ kind: 'removed', text: 'one' }]);
  });

  it('gives no lines for equal texts', () => {
    expect(descriptionDiff('one\ntwo', 'one\ntwo')).toEqual([]);
  });
});
