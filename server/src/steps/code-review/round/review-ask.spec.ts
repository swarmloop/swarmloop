import type { ReviewResult } from '../../../agent-result/definitions/review';
import type { Exchange } from './review-exchange';
import type { Finished } from '../report/reviewer';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { renderQuestions } from '../../research/record';
import { reviewAnswerKey } from '../../shared/review-rounds/review-answer-key';
import { renderReview } from '../report/record';
import { askedParts, type StoredQuestion } from '../../shared/questions/question-parts';
import { askReviewer, reviewAsks, settleAsked } from './review-ask';
import { DataSource } from 'typeorm';
import { StepStatEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { latestStatuses, StepStatuses, storeFinishedVisit } from '../../../history/step-status';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';

const ASKED_AT = '2026-11-15T07:11:43.444Z';

describe('review asks', () => {
  const points = Array.from({ length: 50 }, (_, index) => `${index + 1}. Do ${index + 1} is met`);
  const requirements = Array.from({ length: 50 }, (_, index) => ({
    id: `Do ${index + 1}`,
    status: index === 3 ? ('missing' as const) : ('met' as const),
    note: index === 3 ? 'the skill does not point to project-base.md' : 'done',
  }));
  const result: ReviewResult = { decision: 'return', review: points.join('\n'), summary: [], requirements };
  const finished = [
    { reviewer: { name: 'requirements' }, parsed: { kind: 'r', decision: 'return', body: '', result } },
  ] as unknown as Finished[];
  const exchanges = new Map<string, Exchange>([
    ['requirements', { finding: 'The finding of the round before.', answer: null }],
  ]);

  it('names only the missing point of a 50-point review, and asks about the finding of this round', () => {
    const [ask] = reviewAsks(exchanges, finished, ASKED_AT);

    expect(ask.question).toBe(
      `requirements still returns: ${points.join(' ')} Implement answered the finding before: nothing. Which holds? (asked ${ASKED_AT})`,
    );
    expect(ask.parts.sides).toEqual([
      { who: 'requirements', text: 'Do 4 is missing: the skill does not point to project-base.md' },
      { who: 'implement', text: 'Implement did not answer this point' },
    ]);
    expect(ask.parts.full).toBe(points.join('\n'));
  });

  it('asks nothing when the diff changed', () => {
    // The question no longer depends on the diff: a repeated return asks on any head.
    expect(reviewAsks(exchanges, finished, ASKED_AT)).toHaveLength(1);
  });
});

describe('settling the questions of a subtask review by the epic planner', () => {
  const question = 'code still returns: x. Implement answered: nothing. Which holds? (asked t)';
  const answers = `question: ${question}\nanswer: stands\n`;
  const returned: ReviewResult = {
    decision: 'return',
    review: 'The parser drops a row.',
    summary: ['one'],
    sections: { quality: 'The parser drops a row.', security: 'checked' },
  };
  const passed: ReviewResult = {
    decision: 'ok',
    review: 'Fine.',
    summary: ['ok'],
    reason: 'fine',
    sections: { quality: 'checked', security: 'checked' },
  };

  /** The planner's chat entries and the reviewers whose review counts for the tree `tree`, as the round read them. */
  function setup(
    entries: object[],
    reviews: Record<string, ReviewResult>,
    door: { run?: { id: number; key: string }; statuses?: StepStatuses } = {},
  ) {
    const taken: string[] = [];
    const ended: unknown[] = [];
    const stamps: { kind: string; fingerprint: string }[] = [];
    const bodies: Record<string, string> = {};
    for (const [name, review] of Object.entries(reviews)) {
      bodies[`review_${name}`] = renderReview(review);
      bodies[`review_${name}_result`] = JSON.stringify(review);
    }
    const stored = [
      { id: 5, kind: ARTIFACTS.reviewQuestions.kind, body: renderQuestions([question]) },
      { id: 6, kind: ARTIFACTS.answers.kind, body: answers },
    ];
    const documents = {
      listDocuments: async () => stored,
      latestBody: async (_key: string, kind: string) => bodies[kind] ?? null,
      stampLatest: async (_run: unknown, kind: string, stamp: { fingerprint: string }) =>
        void stamps.push({ kind, fingerprint: stamp.fingerprint }),
    } as unknown as DocumentRepository;
    const planner = {
      chat: { markTaken: async (_key: string, keys: string[]) => void taken.push(...keys) },
      events: { append: async () => undefined, recordLoop: async () => undefined },
      entries,
      counted: Object.keys(reviews),
      fingerprint: 'tree',
      statuses: door.statuses,
    } as never;
    const ctx = {
      opened: { run: door.run ?? { id: 1, key: 'child', attemptsReview: 0 }, startedAt: 't', started: 0 },
      clock: { iso: () => 't', now: () => 0 },
      reread: async () => '{"prompt":"Ship it."}',
      end: async (result: unknown) => void ended.push(result),
    } as unknown as StepContext;
    return { documents, planner, ctx, taken, ended, stamps };
  }
  const entry = (finding: 'holds' | 'ruled-out') => ({
    key: reviewAnswerKey(5),
    role: 'planner',
    kind: 'answer',
    from: 'code-review',
    finding,
    text: 'It does not hold.',
    at: 't',
    state: 'pending',
  });

  it('closes the round as an ok round when the planner ruled the finding out, and stamps the review for its tree', async () => {
    const { documents, planner, ctx, taken, ended, stamps } = setup([entry('ruled-out')], { code: returned });
    await settleAsked(ctx, documents, planner);
    expect(ended).toMatchObject([
      {
        moveTo: undefined,
        visit: {
          documents: expect.arrayContaining([
            expect.objectContaining({ body: expect.stringContaining('decision: ok') }),
          ]),
        },
      },
    ]);
    expect(stamps).toEqual([{ kind: 'review_code', fingerprint: 'tree' }]);
    expect(taken).toEqual([reviewAnswerKey(5)]);
  });

  it('sets only the asked return done in the rows, and the return of a reviewer that asked nothing stays returned', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const run = await db.app.get(RunRepository).openWaiting('child-ruled', '/target');
      const stepStats = data.getRepository<StepStatEntity>(StepStatEntity);
      for (const step of ['code-review-code', 'code-review-behavior']) {
        await storeFinishedVisit(stepStats, {
          runId: run.id,
          step,
          attempt: 1,
          startedAt: ASKED_AT,
          finishedAt: ASKED_AT,
          durationMs: 1,
          status: 'returned',
        });
      }
      const other: ReviewResult = {
        decision: 'return',
        review: 'The cache leaks.',
        summary: ['two'],
        sections: { regressions: 'checked', performance: 'The cache leaks.' },
      };
      const { documents, planner, ctx } = setup(
        [entry('ruled-out')],
        { code: returned, behavior: other },
        {
          run,
          statuses: new StepStatuses(data),
        },
      );
      await settleAsked(ctx, documents, planner);
      const latest = (await latestStatuses(data.manager, [run.id])).get(run.id);
      expect(latest?.get('code-review-code')).toBe('done');
      expect(latest?.get('code-review-behavior')).toBe('returned');
    } finally {
      await db.close();
    }
  });

  it('rules out only the asked return and sends the return of a reviewer that asked nothing to implement', async () => {
    const other: ReviewResult = {
      decision: 'return',
      review: 'The cache leaks.',
      summary: ['two'],
      sections: { regressions: 'checked', performance: 'The cache leaks.' },
    };
    const { documents, planner, ctx, taken, ended, stamps } = setup([entry('ruled-out')], {
      code: returned,
      behavior: other,
    });
    await settleAsked(ctx, documents, planner);
    expect(ended).toMatchObject([{ moveTo: 'implement' }]);
    expect(stamps).toEqual([{ kind: 'review_code', fingerprint: 'tree' }]);
    expect(taken).toEqual([reviewAnswerKey(5)]);
  });

  it('sends the return to implement and takes the answer when the planner says it holds', async () => {
    const { documents, planner, ctx, taken, ended } = setup([entry('holds')], { code: returned });
    await settleAsked(ctx, documents, planner);
    expect(ended).toMatchObject([{ moveTo: 'implement' }]);
    expect(taken).toEqual([reviewAnswerKey(5)]);
  });

  it('sends the return to implement as before when the answer has no typed finding', async () => {
    const { documents, planner, ctx, taken, ended } = setup([], { code: returned, behavior: passed });
    await settleAsked(ctx, documents, planner);
    expect(ended).toMatchObject([{ moveTo: 'implement' }]);
    expect(taken).toEqual([]);
  });

  it('does not read a taken answer of an earlier ask of the same question', async () => {
    const earlier = { ...entry('ruled-out'), key: reviewAnswerKey(2), state: 'taken' };
    const { documents, planner, ctx, ended } = setup([earlier], { code: returned });
    await settleAsked(ctx, documents, planner);
    expect(ended).toMatchObject([{ moveTo: 'implement' }]);
  });
});

describe('putting the questions of the reviewers to the person', () => {
  const ask = (reviewer: string, decide: string): StoredQuestion => ({
    question: `${reviewer} still returns: x. Which holds? (asked t)`,
    parts: askedParts(decide, 't', { asker: `code-review-${reviewer}` }),
  });
  const recorded = [{ kind: 'review_code', body: 'review' }] as never;
  const carried = { documents: recorded, call: null, usage: { tokensIn: 0, tokensOut: 0, usd: 0, samples: [] } };

  /** The documents a visit writes beside its end, kept in memory by kind. */
  function store() {
    const bodies = new Map<string, string>();
    const documents = {
      latestBody: async (_key: string, kind: string) => bodies.get(kind) ?? null,
      putDocument: async (_run: unknown, kind: string, body: string) => void bodies.set(kind, body),
      appendLatest: async (_run: unknown, kind: string, change: (latest: string) => string) =>
        void bodies.set(kind, change(bodies.get(kind) ?? '')),
    } as unknown as DocumentRepository;
    return { documents, bodies };
  }

  function open() {
    const ended: { moveTo?: string; visit: { documents: { kind: string; body: string }[] } }[] = [];
    const ctx = {
      opened: { run: { id: 1, key: 'run', attemptsReview: 0 }, startedAt: 't', started: 0 },
      clock: { iso: () => 't', now: () => 0 },
      reread: async () => '{"prompt":"Ship it."}',
      end: async (result: never) => void ended.push(result),
    } as unknown as StepContext;
    return { ctx, ended };
  }
  const bodyOf = (ended: ReturnType<typeof open>['ended'], kind: string) =>
    ended[0].visit.documents.find((document) => document.kind === kind)?.body;

  it('waits for the person with the questions and their parts when none was answered before', async () => {
    const { ctx, ended } = open();
    const { documents, bodies } = store();
    const asks = [ask('code', 'Is the code review right?')];

    await askReviewer(ctx, asks, [], carried, documents);

    expect(ended[0].moveTo).toBeUndefined();
    expect(bodyOf(ended, ARTIFACTS.reviewQuestions.kind)).toBe(renderQuestions([asks[0].question]));
    expect(JSON.parse(bodyOf(ended, ARTIFACTS.questionParts.kind) ?? '[]')).toHaveLength(1);
    expect(bodies.has(ARTIFACTS.answers.kind)).toBe(false);
  });

  it('settles a question the person answered before as the person decided, and puts nothing', async () => {
    const { ctx, ended } = open();
    const { documents } = store();
    const record = [{ asker: 'code-review-code', decide: 'Is  the code review right?', answer: 'It holds.', at: 't' }];

    await askReviewer(ctx, [ask('code', 'Is the code review right?')], record, carried, documents);

    expect(ended[0].moveTo).toBe('implement');
    expect(bodyOf(ended, ARTIFACTS.issues.kind)).toContain('The person decided: It holds.');
    expect(bodyOf(ended, ARTIFACTS.reviewQuestions.kind)).toBe('');
    expect(bodyOf(ended, 'review_code')).toBe('review');
  });

  it('waits for the questions not answered before and keeps the answers of the others', async () => {
    const { ctx, ended } = open();
    const { documents, bodies } = store();
    const [first, second] = [
      ask('code', 'Is the code review right?'),
      ask('behavior', 'Is the behavior review right?'),
    ];
    const record = [{ asker: 'code-review-code', decide: first.parts.decide, answer: 'It holds.', at: 't' }];

    await askReviewer(ctx, [first, second], record, carried, documents);

    expect(ended[0].moveTo).toBeUndefined();
    expect(bodies.get(ARTIFACTS.answers.kind)).toBe(`question: ${first.question}\nanswer: It holds.\n`);
    // The record holds that answer already: giving it back leaves the record, and the time of the answer, as it is.
    expect(bodies.has(ARTIFACTS.answeredQuestions.kind)).toBe(false);
    expect(bodyOf(ended, ARTIFACTS.reviewQuestions.kind)).toBe(renderQuestions([first.question, second.question]));
  });
});
