import { headedAnswer, readAnswerHead } from './answers';

describe('headedAnswer', () => {
  it('heads a planner decision and a person answer', () => {
    expect(headedAnswer('planner', 'Take option (a).')).toBe('The planner decided: Take option (a).');
    expect(headedAnswer('person', 'Take option (a).')).toBe('The person answered: Take option (a).');
  });
});

describe('readAnswerHead', () => {
  it('reads the source and the bare body of a headed answer', () => {
    expect(readAnswerHead('The planner decided: Take option (a).')).toEqual({
      source: 'planner',
      body: 'Take option (a).',
    });
    expect(readAnswerHead('The person answered: Yes.')).toEqual({ source: 'person', body: 'Yes.' });
  });

  it('removes only the real head from a body that starts with a head', () => {
    const body = 'The person answered: quoted words';
    expect(readAnswerHead(headedAnswer('planner', body))).toEqual({ source: 'planner', body });
  });

  it('gives null for an answer with no head', () => {
    expect(readAnswerHead('Take option (a).')).toBeNull();
  });
});
