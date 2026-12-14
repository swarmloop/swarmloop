import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { OpenReviewRound } from '../../../steps/shared/review-rounds/open-review-rounds';
import { phases } from './flow';
import { StoredReviews } from './review-reads.spec-helpers';

const ANGLES = ['requirements', 'code', 'behavior'];

type Chip = { status: string; current: boolean; note?: string };

/** The code-review chips of a running round that began after the stored answers, by chip name. */
async function board(
  round: OpenReviewRound | undefined,
  launched: string[] = [],
  stored: Record<string, 'ok' | 'return'> = {},
): Promise<Record<string, Chip>> {
  const reads = new StoredReviews();
  for (const name of launched) reads.store(name, 'two', { launched: true });
  const documents = Object.entries(stored).map(([angle, decision]) => ({
    stepStatId: 1,
    kind: `review_${angle}`,
    body: `old\ndecision: ${decision}\n`,
  })) as DocumentEntity[];
  const stats = [
    { id: 1, step: 'code-review', attempt: 1, status: 'waiting', stepStartedAt: new Date(1000).toISOString() },
  ] as StepStatEntity[];
  const run = {
    id: 1,
    key: 'K-1',
    status: 'running',
    currentStep: 'code-review',
    activeAttempt: 'two',
    stepStartedAt: new Date(5000).toISOString(),
  } as RunEntity;
  const steps = (await phases(run, stats, documents, reads, [], round)).find(
    (phase) => phase.phase === 'code-review',
  )!.steps;
  return Object.fromEntries(steps.map((step) => [step.name, step as Chip]));
}

const shown = (chips: Record<string, Chip>, name: string): [string, boolean] => [
  chips[name].status,
  chips[name].current,
];

describe('chips of an open code-review round', () => {
  const only: OpenReviewRound = { reviewers: ['requirements'], reportDue: false, reportStarted: false };
  const stored = { code: 'ok', behavior: 'return' } as const;

  it('shows a Run again reviewer as preparing, then running, and the others as stored', async () => {
    expect(shown(await board(only, [], stored), 'code-review-requirements')).toEqual(['preparing', true]);
    const chips = await board(only, ['code-review-requirements'], stored);
    expect(shown(chips, 'code-review-requirements')).toEqual(['running', true]);
    expect(shown(chips, 'code-review-code')).toEqual(['done', false]);
    expect(shown(chips, 'code-review-behavior')).toEqual(['done', false]);
  });

  it('shows the stored status of the report when the round does not write it', async () => {
    expect(shown(await board(only, ['code-review-requirements'], stored), 'code-review')).toEqual(['done', false]);
  });

  it('shows reviewers kept from stored answers as stored and the others as running', async () => {
    const round: OpenReviewRound = {
      reviewers: ['requirements', 'code'],
      reportDue: true,
      reportStarted: false,
    };
    const chips = await board(round, ['code-review-code'], { behavior: 'return' });
    expect(shown(chips, 'code-review-behavior')).toEqual(['done', false]);
    for (const name of ['requirements', 'code']) {
      expect(shown(chips, `code-review-${name}`)).toEqual(['running', true]);
    }
  });

  it("shows today's chips when the server has no open round", async () => {
    const launched = ['code-review-code'];
    const chips = await board(undefined, launched, stored);
    for (const name of ANGLES) {
      expect(shown(chips, `code-review-${name}`)).toEqual(['running', true]);
    }
    expect(shown(chips, 'code-review')).toEqual(['running', true]);
  });

  it('shows a due report as waiting for the running reviewers until its agent starts, then running', async () => {
    const round: OpenReviewRound = { reviewers: ['code', 'behavior'], reportDue: true, reportStarted: false };
    const waiting = (await board(round, ['code-review-code'], { requirements: 'ok' }))['code-review'];
    expect(waiting).toMatchObject({ status: 'waiting', current: false, note: 'waits for code and behavior' });
    const started = (await board({ ...round, reportStarted: true }, ['code-review-report']))['code-review'];
    expect(started).toMatchObject({ status: 'running', current: true });
  });

  it('shows the three reviewers of a new round on a run the retired five reviewed before', async () => {
    const round: OpenReviewRound = { reviewers: ANGLES, reportDue: true, reportStarted: false };
    const chips = await board(round, [], { quality: 'return', security: 'ok' });
    expect(Object.keys(chips)).toEqual([
      'code-review-requirements',
      'code-review-code',
      'code-review-behavior',
      'code-review',
    ]);
    expect(shown(chips, 'code-review-code')).toEqual(['preparing', true]);
    expect(Object.keys(await board(undefined, [], { quality: 'return' }))).toContain('code-review-quality');
  });
});
