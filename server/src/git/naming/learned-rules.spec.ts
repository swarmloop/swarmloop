import { formatLearned, inForce, parseLearned, type LearnedRules } from './learned-rules';

/** A rule learned in `api` against the commit `commit: {subject}`. */
const LEARNED: LearnedRules = {
  rules: { commit: '{type}: {subject}' },
  was: { api: { commit: '{subject}' } },
};

describe('inForce', () => {
  it('applies a learned rule while the committed value is the one it was learned against', () => {
    expect(inForce({ commit: '{subject}' }, [LEARNED], 'api')).toEqual({ commit: '{type}: {subject}' });
  });

  it('lets a committed value that changed since win over the learned rule', () => {
    expect(inForce({ commit: '[{ticket}] {subject}' }, [LEARNED], 'api')).toEqual({ commit: '[{ticket}] {subject}' });
  });

  it('leaves a repository without a committed record of the rule untouched', () => {
    expect(inForce({ commit: '{subject}' }, [LEARNED], 'web')).toEqual({ commit: '{subject}' });
  });

  it('keeps the committed keys the rule does not name', () => {
    expect(inForce({ commit: '{subject}', target: 'main' }, [LEARNED], 'api')).toEqual({
      commit: '{type}: {subject}',
      target: 'main',
    });
  });
});

describe('the learned rules document', () => {
  it('reads back what it wrote', () => {
    expect(parseLearned(formatLearned(LEARNED))).toEqual(LEARNED);
  });
});
