import { describe, expect, it } from 'vitest';
import { actionSentence } from './action-words';

describe('actionSentence', () => {
  it('a deleted milestone reads deleted milestone M3', () => {
    expect(actionSentence([], { action: 'delete milestone', milestone: 'M3', tasks: 'one, two', who: 'ada' })).toBe(
      'ada deleted milestone M3.',
    );
  });
});
