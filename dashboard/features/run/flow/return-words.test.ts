import { describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { returnLine, returnTag } from './return-words';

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
