import { describe, expect, it } from 'vitest';
import { actionSentence } from './action-words';

describe('actionSentence', () => {
  it('a deleted milestone reads deleted milestone M3', () => {
    expect(actionSentence([], { action: 'delete milestone', milestone: 'M3', tasks: 'one, two', who: 'ada' })).toBe(
      'ada deleted milestone M3.',
    );
  });

  it('a repository access change reads as the repository and its new access', () => {
    expect(
      actionSentence([], { action: 'set repository access', repository: 'web', access: 'read only', who: 'ada' }),
    ).toBe('ada set web to read only.');
  });

  it('an old add requirements line reads as a change of the backlog', () => {
    expect(actionSentence([], { action: 'add requirements', milestone: 'M3', who: 'ada' })).toBe(
      'ada changed the backlog.',
    );
  });
});
