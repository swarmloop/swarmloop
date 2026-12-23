import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { checkedSections, resultAnswer } from '../../../testing/result-answer';
import type { RunEntity, StepStatEntity } from '../../../history/entities';
import { StoredReviews, type StoredReviewer } from '../flow/review-reads.spec-helpers';
import { ReviewerSteps } from './reviewer-steps';

const NAME = 'code-review-code';

const decision = (value: 'ok' | 'return'): string =>
  resultAnswer('notes', { decision: value, review: 'notes', summary: ['notes'], ...checkedSections('code') });

/** The reviewer step of a run in code review, whose stored events and call rows are `reads`; no file exists anywhere. */
function reviewerSteps(
  reads: StoredReviews,
  over: { running: boolean; stats?: StepStatEntity[]; documents?: object[] },
) {
  const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'two' } as RunEntity;
  const steps = new ReviewerSteps({
    runs: { findRun: async () => run } as never,
    documents: { listDocuments: async () => over.documents ?? [] } as never,
    visits: {
      listStats: async () => over.stats ?? [],
      listSamples: async () => [],
      exchangeLog: async () => ({ rows: [], withText: new Set() }),
    } as never,
    calls: { ...reads.calls, rowsOfAttempt: async () => [], rowsOfVisit: async () => [] },
    events: reads.events,
    config: new AppConfig(testEnv()),
    reviewRunning: () => over.running,
    runningVisit: async (_run, _name, previous) => ({ status: 'running', attempt: previous + 1 }) as never,
    meta: async () => ({}) as never,
  });
  return { steps, run };
}

function stepOf(reads: StoredReviews, over: { running: boolean; stats?: StepStatEntity[]; documents?: object[] }) {
  return reviewerSteps(reads, over).steps.step('K-1', NAME);
}

const only = (stored: StoredReviewer) => new StoredReviews().store(NAME, 'two', stored);

describe('ReviewerSteps from stored events', () => {
  it('shows a running visit for a reviewer that launched and has no end yet', async () => {
    const view = await stepOf(only({ launched: true }), { running: true });
    expect(view.visits.map((visit) => visit.status)).toEqual(['running']);
  });

  it('shows the verdict of a reviewer that ended, from what its agent said', async () => {
    const view = await stepOf(only({ launched: true, ended: true, said: [decision('return')] }), { running: true });
    expect(view.visits.map((visit) => visit.status)).toEqual(['returned']);
  });

  it('shows no visit while nothing has launched', async () => {
    expect((await stepOf(only({ called: true }), { running: true })).visits).toEqual([]);
  });

  it('sizes the log of a finished visit from its stored messages', async () => {
    const stats = [{ id: 7, step: 'code-review', attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const documents = [{ stepStatId: 7, kind: 'review_code', body: 'notes', attempt: 1, createdAt: '2026-01-01' }];
    const reads = new StoredReviews().store(NAME, 'one', { launched: true, ended: true, said: ['abcde', 'fg'] });
    const view = await stepOf(reads, { running: false, stats, documents });
    expect(view.visits).toMatchObject([{ attemptId: 'one', logBytes: 8 }]);
  });

  it("sizes the log of a reviewer's own visit from its stored messages, not from a file", async () => {
    const stats = [{ id: 8, step: NAME, attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const reads = new StoredReviews().store(NAME, 'one', { launched: true, ended: true, said: ['abc', 'de'] });
    const view = await stepOf(reads, { running: false, stats });
    expect(view.visits).toMatchObject([{ attemptId: 'one', logBytes: 6 }]);
  });

  it('builds the same visits from the rows it is given as the step reads', async () => {
    const stats = [{ id: 7, step: 'code-review', attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const documents = [{ stepStatId: 7, kind: 'review_code', body: 'notes', attempt: 1, createdAt: '2026-01-01' }];
    const reads = new StoredReviews().store(NAME, 'one', { launched: true, ended: true, said: ['abcde', 'fg'] });
    const { steps, run } = reviewerSteps(reads, { running: false, stats, documents });
    const read = await steps.step('K-1', NAME);
    expect(read.visits).toHaveLength(1);
    expect(await steps.visitsOf(run, NAME, documents as never, stats)).toEqual(read.visits);
  });
});
