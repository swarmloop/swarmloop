import { describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { returnKey, returnLine, returnTag, visitsLine } from './return-words';

const edge: FlowView['returns'][number] = {
  counter: 'review',
  count: 2,
  from: 'code-review',
  to: 'implement',
  words: 'Code review sent it back: requirements, quality',
};

describe('returnTag', () => {
  it('gives the step that sent the work back and how many times, and no target', () => {
    expect(returnTag(edge)).toEqual({ step: 'code review sent it back', times: '×2' });
  });
});

describe('returnLine', () => {
  it('still says the whole return: from, to, how many times and why', () => {
    expect(returnLine(edge)).toBe(
      'code review → implement · 2 times · Code review sent it back: requirements, quality',
    );
  });
});

const rebase = (to: string): FlowView['returns'][number] => ({
  counter: 'rebase',
  count: 1,
  from: 'pipeline',
  to,
  words: `The target branch moved and the run was rebased; it went on to ${to}`,
});

describe('a rebase line', () => {
  it('is tagged rebased with its count', () => {
    expect(returnTag({ ...rebase('checks'), count: 3 })).toEqual({ step: 'rebased', times: '×3' });
  });

  it('says in the visits of a step that the target branch moved, beside the returns that made it', () => {
    const review = { ...edge, count: 1 };
    expect(visitsLine('implement', 3, [review, rebase('implement')])).toBe(
      '3 visits: code review sent it back once, rebased after the target branch moved once',
    );
  });

  it('is told apart from another rebase line by the step it went to', () => {
    expect(returnKey(rebase('implement'))).not.toBe(returnKey(rebase('checks')));
  });
});
