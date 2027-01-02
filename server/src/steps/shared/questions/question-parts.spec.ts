import type { ReviewResult } from '../../../agent-result/definitions/review';
import { askedQuestion, questionFor } from '../../implement/split/questions';
import {
  answeredBefore,
  imagesOf,
  askedParts,
  readAnsweredQuestions,
  readStoredQuestions,
  reviewParts,
  type AnsweredQuestion,
  type PlannerLine,
  askedAgain,
  askerOf,
} from './question-parts';

const ASKED_AT = '2026-11-15T07:11:43.444Z';

function result(extra: Partial<ReviewResult>): ReviewResult {
  return { decision: 'return', review: 'text', summary: [], ...extra };
}

describe('question parts', () => {
  it('names only the marks that are not met, and the missing answer of implement', () => {
    const requirements = [
      { id: 'Do 3', status: 'met' as const, note: 'fine' },
      { id: 'Do 4', status: 'missing' as const, note: 'the skill does not point to project-base.md' },
      { id: 'Do 5', status: 'partial' as const, note: 'half done' },
    ];
    const parts = reviewParts(
      'requirements',
      null,
      result({ requirements, review: '1. Do 3 met\n2. Do 4 missing' }),
      ASKED_AT,
    );

    expect(parts.decide).toBe('Is the requirements review right that Do 4 is missing, Do 5 is partial?');
    expect(parts.sides).toEqual([
      {
        who: 'requirements',
        text: 'Do 4 is missing: the skill does not point to project-base.md\nDo 5 is partial: half done',
      },
      { who: 'implement', text: 'Implement did not answer this point' },
    ]);
    expect(parts.full).toBe('1. Do 3 met\n2. Do 4 missing');
    expect(parts.askedAt).toBe(ASKED_AT);
  });

  it('falls back to the reason of the reviewer and shows the answer of implement', () => {
    const parts = reviewParts(
      'quality',
      ' It is on purpose. ',
      result({ reason: 'still wrong', review: 'The review of this round.' }),
      ASKED_AT,
    );

    expect(parts.decide).toBe('Is the quality review right that still wrong?');
    expect(parts.sides).toEqual([
      { who: 'quality', text: 'still wrong' },
      { who: 'implement', text: 'It is on purpose.' },
    ]);
    expect(parts.full).toBe('The review of this round.');
  });

  it('says who asked: the task of a handed-up question and the reviewer of a review question', () => {
    const handedUp = askedQuestion('a', 'Which one?', ASKED_AT).parts;
    expect(handedUp.asker).toBe('subtask:a');
    expect(handedUp.entry).toBeUndefined();
    expect(reviewParts('quality', null, result({}), ASKED_AT).asker).toBe('code-review-quality');
  });

  it('gives a subtask question the planner side and no full text', () => {
    const parts = askedParts('Which one?', ASKED_AT);

    expect(parts).toEqual({
      decide: 'Which one?',
      sides: [{ who: 'planner', text: 'The planner gave no answer.' }],
      full: '',
      askedAt: ASKED_AT,
    });
    expect(askedQuestion('a', 'Which one?', ASKED_AT).question).toBe(questionFor('a', 'Which one?', ASKED_AT));
  });

  it('keeps the images and the approver of a question, and has none when it names none', () => {
    const image = { id: 'a.png', name: 'a.png', size: 3, path: '/files/RUN-1/images/plan/1/a.png' };

    expect(askedParts('Ok?', ASKED_AT, { attachments: [image], approval: 'person' })).toMatchObject({
      attachments: [image],
      approval: 'person',
    });
    expect(askedParts('Ok?', ASKED_AT, { asker: 'plan' })).not.toHaveProperty('approval');
  });

  it('gives a question that went up the chain one side per planner, in order', () => {
    const lines: PlannerLine[] = [
      { who: 'run planner', text: 'Not sure.' },
      { who: 'epic planner', text: 'The planner gave no answer.' },
    ];

    expect(askedParts('Which one?', ASKED_AT, {}, lines).sides).toEqual(lines);
  });

  it('finds the answer already given to the same asker, whatever the whitespace and the time asked', () => {
    const record: AnsweredQuestion[] = [{ asker: 'a', decide: ' Which\n one? ', answer: 'This one', at: ASKED_AT }];

    expect(answeredBefore(record, 'a', 'Which   one?')).toBe('This one');
    expect(answeredBefore(record, 'b', 'Which one?')).toBeNull();
    expect(answeredBefore(record, 'a', 'Which other?')).toBeNull();
  });

  it('reads a stored list, and an empty one from a body that is not a list', () => {
    const stored = [{ question: 'a', parts: askedParts('a', ASKED_AT) }];

    expect(readStoredQuestions(JSON.stringify(stored))).toEqual(stored);
    expect(readStoredQuestions('not json')).toEqual([]);
    expect(readStoredQuestions('{"a":1}')).toEqual([]);
  });

  it('reads the record of answers, and none from an empty body', () => {
    const record: AnsweredQuestion[] = [{ asker: 'subtask:a', decide: 'Which?', answer: 'This', at: ASKED_AT }];

    expect(readAnsweredQuestions(JSON.stringify(record))).toEqual(record);
    expect(readAnsweredQuestions('')).toEqual([]);
  });

  it('names the answer of a line the asker was answered before, and nothing for the others', () => {
    const record: AnsweredQuestion[] = [{ asker: 'plan', decide: 'Which  one?', answer: 'This', at: ASKED_AT }];

    expect(askedAgain(['Which one?', 'Which other?'], record, 'plan')).toEqual([
      'Which one? was answered: This; go on with it and leave it out',
    ]);
    expect(askedAgain(['Which one?'], record, 'research')).toEqual([]);
  });
});

describe('imagesOf', () => {
  const files = [{ id: 'a', name: 'a.png', size: 1, path: '/files/a.png' }];

  it('is the routes alone for a question with no ask, and adds the event of an ask', () => {
    expect(imagesOf({ attachments: files })).toBe('/files/a.png');
    expect(imagesOf({})).toBe('');
    expect(imagesOf({ attachments: files, ask: 't1' })).toBe('/files/a.png\nt1');
  });

  it('tells the same words over the same pictures apart by their ask', () => {
    const record: AnsweredQuestion[] = [
      { asker: 'plan', decide: 'OK?', answer: 'no', at: 't', images: imagesOf({ attachments: files, ask: 't1' }) },
    ];
    expect(answeredBefore(record, 'plan', 'OK?', imagesOf({ attachments: files, ask: 't1' }))).toBe('no');
    expect(answeredBefore(record, 'plan', 'OK?', imagesOf({ attachments: files, ask: 't2' }))).toBeNull();
    expect(answeredBefore(record, 'plan', 'OK?', imagesOf({ attachments: files }))).toBeNull();
  });
});

describe('askerOf', () => {
  it('names a subtask by its task, whatever the step', () => {
    const part = { key: 'RUN-7', taskId: 'a2', parentRunId: 1 };

    expect(askerOf(part, 'plan')).toBe('subtask:a2');
    expect(askerOf(part, 'implement')).toBe('subtask:a2');
  });

  it('names a subtask with no task by its key', () => {
    expect(askerOf({ key: 'RUN-7', taskId: null, parentRunId: 1 }, 'plan')).toBe('subtask:RUN-7');
  });

  it('names the step of a top run, reviewers included', () => {
    const top = { key: 'RUN-7', taskId: null, parentRunId: null };

    expect(askerOf(top, 'plan')).toBe('plan');
    expect(askerOf(top, 'code-review-security')).toBe('code-review-security');
  });
});
