import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { LatestRow } from '../../../history/step-status';
import { phases } from './flow';

/** A step's newest row: its word, and open while its visit runs or waits. */
const row = (status: string): LatestRow => ({ status, open: ['preparing', 'running', 'waiting'].includes(status) });

type Chip = { status: string; current: boolean; attempts: number; note?: string };

/**
 * The code-review chips of a run at code review, built from the newest row of each step (`words`) and the stored reviews
 * of the angles (`decisions`), by chip name.
 */
async function board(
  words: Record<string, string>,
  decisions: Record<string, 'ok' | 'return'> = {},
): Promise<Record<string, Chip>> {
  const latest = new Map(Object.entries(words).map(([step, word]) => [step, row(word)]));
  const documents = Object.entries(decisions).map(([angle, decision]) => ({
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
  const steps = (await phases(run, stats, documents, latest)).find((phase) => phase.phase === 'code-review')!.steps;
  return Object.fromEntries(steps.map((step) => [step.name, step as Chip]));
}

const shown = (chips: Record<string, Chip>, name: string): [string, boolean] => [
  chips[name].status,
  chips[name].current,
];

describe('chips of an open code-review round', () => {
  const ROUND = {
    'code-review-requirements': 'preparing',
    'code-review-code': 'done',
    'code-review-behavior': 'done',
    'code-review': 'waiting',
  };

  it('shows a reviewer that runs again as preparing, then running, and the others as stored', async () => {
    expect(shown(await board(ROUND), 'code-review-requirements')).toEqual(['preparing', true]);
    const chips = await board({ ...ROUND, 'code-review-requirements': 'running' });
    expect(shown(chips, 'code-review-requirements')).toEqual(['running', true]);
    expect(shown(chips, 'code-review-code')).toEqual(['done', false]);
    expect(shown(chips, 'code-review-behavior')).toEqual(['done', false]);
  });

  it('shows the stored status of the report when the round does not write it', async () => {
    expect(shown(await board({ ...ROUND, 'code-review': 'done' }), 'code-review')).toEqual(['done', false]);
  });

  it('shows reviewers kept from stored answers as stored and the others as running', async () => {
    const chips = await board({
      'code-review-requirements': 'running',
      'code-review-code': 'running',
      'code-review-behavior': 'done',
      'code-review': 'waiting',
    });
    expect(shown(chips, 'code-review-behavior')).toEqual(['done', false]);
    for (const name of ['requirements', 'code']) {
      expect(shown(chips, `code-review-${name}`)).toEqual(['running', true]);
    }
  });

  it('shows a running report and a running reviewer as running, whatever the round stored before', async () => {
    const chips = await board({
      'code-review-requirements': 'done',
      'code-review-code': 'running',
      'code-review-behavior': 'done',
      'code-review': 'running',
    });
    expect(shown(chips, 'code-review-code')).toEqual(['running', true]);
    expect(shown(chips, 'code-review')).toEqual(['running', true]);
  });

  it('shows a due report as waiting for the running reviewers until its agent starts, then running', async () => {
    const waiting = (
      await board({
        'code-review-requirements': 'done',
        'code-review-code': 'running',
        'code-review-behavior': 'preparing',
        'code-review': 'waiting',
      })
    )['code-review'];
    expect(waiting).toMatchObject({ status: 'waiting', current: false, note: 'waits for code and behavior' });
    const started = (
      await board({
        'code-review-requirements': 'done',
        'code-review-code': 'done',
        'code-review-behavior': 'done',
        'code-review': 'running',
      })
    )['code-review'];
    expect(started).toMatchObject({ status: 'running', current: true });
  });

  it('counts the report attempt only once its agent runs, not while the code review prepares its round', async () => {
    const words = { 'code-review-requirements': 'done', 'code-review-code': 'done', 'code-review-behavior': 'done' };
    const preparing = (await board({ ...words, 'code-review': 'preparing' }))['code-review'];
    const running = (await board({ ...words, 'code-review': 'running' }))['code-review'];
    expect(preparing).toMatchObject({ status: 'preparing', current: true });
    expect(running.attempts).toBe(preparing.attempts + 1);
  });

  it('shows the three reviewers of a new round on a run the retired five reviewed before', async () => {
    const chips = await board(
      { 'code-review-code': 'preparing', 'code-review': 'waiting' },
      { quality: 'return', security: 'ok' },
    );
    expect(Object.keys(chips)).toEqual([
      'code-review-requirements',
      'code-review-code',
      'code-review-behavior',
      'code-review',
    ]);
    expect(shown(chips, 'code-review-code')).toEqual(['preparing', true]);
    expect(Object.keys(await board({}, { quality: 'return' }))).toContain('code-review-quality');
  });
});
