import { describe, expect, it } from 'vitest';
import { stepSegments } from './step-segments';

describe('stepSegments', () => {
  it('gives done, running, waiting and blocked in that order, each sized by its count', () => {
    const segments = stepSegments({ done: 3, running: 2, waiting: 4, blocked: 1 });
    expect(segments.map((segment) => [segment.key, segment.value])).toEqual([
      ['done', 3],
      ['running', 2],
      ['waiting', 4],
      ['blocked', 1],
    ]);
  });

  it('colours them success, info, disabled and error', () => {
    const colors = stepSegments({ done: 1, running: 1, waiting: 1, blocked: 1 }).map((segment) => segment.color);
    expect(colors).toEqual(['success.main', 'info.main', 'action.disabled', 'error.main']);
  });
});
