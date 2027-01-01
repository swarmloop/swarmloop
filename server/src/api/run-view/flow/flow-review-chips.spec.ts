import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { LatestRow } from '../../../history/step-status';
import { phases } from './flow';

/** A step's newest row: its word, and open while its visit runs or waits. */
const row = (status: string): LatestRow => ({ status, open: ['preparing', 'running', 'waiting'].includes(status) });

/** The newest rows of a run, by step name. */
const rowsOf = (words: Record<string, string>): Map<string, LatestRow> =>
  new Map(Object.entries(words).map(([step, word]) => [step, row(word)]));

/** The steps of a phase, by name, with their statuses. */
const statusesOf = (flow: Awaited<ReturnType<typeof phases>>, phase?: string): Record<string, string> =>
  Object.fromEntries(
    flow
      .filter((item) => phase === undefined || item.phase === phase)
      .flatMap((item) => item.steps)
      .map((step) => [step.name, step.status]),
  );

const ANGLES = ['requirements', 'code', 'behavior'];
const roundOne = new Date(1000);
const roundTwo = new Date(5000);

/** Round 2 of a run at code review, from the newest rows it holds; round 1 returned on every angle and stored its visit. */
async function chips(words: Record<string, string>): Promise<Record<string, string>> {
  const documents = [
    ...ANGLES.map((angle) => ({ stepStatId: 1, kind: `review_${angle}`, body: 'old\ndecision: return\n' })),
  ] as DocumentEntity[];
  const stats = [
    { id: 1, step: 'code-review', attempt: 1, status: 'returned', stepStartedAt: roundOne.toISOString() },
  ] as StepStatEntity[];
  const run = {
    id: 1,
    key: 'K-1',
    status: 'running',
    currentStep: 'code-review',
    activeAttempt: 'two',
    stepStartedAt: roundTwo.toISOString(),
  } as RunEntity;
  return statusesOf(await phases(run, stats, documents, rowsOf(words)), 'code-review');
}

describe('reviewer chip in a later round', () => {
  it('does not show the decision of round 1 before round 2 has stored a row for the reviewer', async () => {
    expect((await chips({}))['code-review-code']).not.toBe('done');
  });

  it('shows only the running attempt', async () => {
    expect((await chips({ 'code-review-code': 'running' }))['code-review-code']).toBe('running');
  });
});

describe('reviewer chip of a limited reviewer', () => {
  it('shows a reviewer that a provider limit stopped as waiting, not failed', async () => {
    const run = { key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [
      { id: 1, step: 'code-review-code', status: 'interrupted', killReason: 'RUNTIME_LIMIT', attempt: 1 },
    ] as StepStatEntity[];
    const steps = (await phases(run, stats, [], rowsOf({ 'code-review-code': 'waiting' }))).flatMap(
      (phase) => phase.steps,
    );
    expect(steps.find((item) => item.name === 'code-review-code')?.status).toBe('waiting');
  });
});

describe('chips of a code-review that is preparing', () => {
  async function reviewChips(words: Record<string, string>): Promise<Record<string, string>> {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'aaa' } as RunEntity;
    return statusesOf(await phases(run, [], [], rowsOf(words)), 'code-review');
  }

  it('shows every reviewer as preparing, never idle, and the report as waiting for them right after checks end', async () => {
    const chips = await reviewChips({
      'code-review-requirements': 'preparing',
      'code-review-code': 'preparing',
      'code-review-behavior': 'preparing',
      'code-review': 'waiting',
    });

    expect(Object.keys(chips).length).toBeGreaterThan(2);
    expect(Object.values(chips).filter((status) => status === 'idle')).toEqual([]);
    expect(chips['code-review-code']).toBe('preparing');
    expect(chips['code-review']).toBe('waiting');
  });

  it('shows no card as preparing once the reviewers have launched', async () => {
    const chips = await reviewChips({
      'code-review-requirements': 'running',
      'code-review-code': 'running',
      'code-review-behavior': 'running',
      'code-review': 'running',
    });

    expect(Object.values(chips)).not.toContain('preparing');
    expect(chips['code-review-requirements']).toBe('running');
  });

  it('keeps a card idle when the run is not in code-review', async () => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'implement', activeAttempt: 'aaa' } as RunEntity;
    const steps = (await phases(run, [], [], new Map())).flatMap((phase) => phase.steps);
    expect(steps.find((item) => item.name === 'code-review-code')?.status).toBe('idle');
  });
});

describe('chips of a second code-review round', () => {
  const NOT_YET = ['returned', 'failed', 'waiting', 'done', 'idle'];

  it('shows a reviewer that was admitted and not launched as preparing, and the others, as running', async () => {
    const shown = await chips({
      'code-review-requirements': 'running',
      'code-review-code': 'running',
      'code-review-behavior': 'preparing',
      'code-review': 'waiting',
    });
    expect(Object.values(shown).filter((status) => NOT_YET.includes(status))).toEqual(['waiting']);
    expect(shown['code-review-code']).toBe('running');
    expect(shown['code-review-behavior']).toBe('preparing');
    expect(shown['code-review']).toBe('waiting');
  });

  it('walks one reviewer through preparing, running, done and returned from its stored rows alone', async () => {
    const code = 'code-review-code';
    const rest = { 'code-review-requirements': 'running', 'code-review-behavior': 'running' };
    expect((await chips({ ...rest, [code]: 'preparing' }))[code]).toBe('preparing');
    expect((await chips({ ...rest, [code]: 'running' }))[code]).toBe('running');
    expect((await chips({ ...rest, [code]: 'done' }))[code]).toBe('done');
    expect((await chips({ ...rest, [code]: 'returned' }))[code]).toBe('returned');
  });

  it('shows only the reviewer that decided in round 2 as decided, and the report as running', async () => {
    const shown = await chips({
      'code-review-code': 'done',
      'code-review-behavior': 'running',
      'code-review-requirements': 'running',
      'code-review': 'running',
    });
    expect(shown['code-review-code']).toBe('done');
    expect(shown['code-review-behavior']).toBe('running');
    expect(shown['code-review-requirements']).toBe('running');
    expect(shown['code-review']).toBe('running');
  });

  it('shows a reviewer that returned in round 2 as returned and the report as returned once all decided', async () => {
    const shown = await chips({
      'code-review-requirements': 'done',
      'code-review-code': 'returned',
      'code-review-behavior': 'done',
      'code-review': 'returned',
    });
    expect(shown['code-review-code']).toBe('returned');
    expect(shown['code-review-requirements']).toBe('done');
    expect(shown['code-review']).toBe('returned');
  });

  it('shows the report as done once all decided ok, and as running while its visit is not stored', async () => {
    const all = {
      'code-review-requirements': 'done',
      'code-review-code': 'done',
      'code-review-behavior': 'done',
    };
    expect((await chips({ ...all, 'code-review': 'done' }))['code-review']).toBe('done');
    expect((await chips({ ...all, 'code-review': 'running' }))['code-review']).toBe('running');
  });
});

describe('reviewer chip after the round ended', () => {
  /** The run waits with no active attempt; the reviewer's newest row is the one the round left it with. */
  async function chipOf(word: string | undefined): Promise<string | undefined> {
    const words: Record<string, string> = word === undefined ? {} : { 'code-review-code': word };
    const run = { id: 1, key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [{ id: 1, step: 'code-review', attemptId: 'old' }] as StepStatEntity[];
    const steps = (await phases(run, stats, [], rowsOf(words))).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')?.status;
  }

  it('shows the word the reviewer answered with', async () => {
    expect(await chipOf('done')).toBe('done');
  });

  it('shows a reviewer that ended without a decision as failed', async () => {
    expect(await chipOf('failed')).toBe('failed');
  });
});

describe('reviewer chip seen only through an older attempt', () => {
  /** A newer attempt 'new' is active; the reviewer has no stat of its own, and its row is the one the round left it with. */
  async function chipOf(word: string | undefined) {
    const words: Record<string, string> = word === undefined ? {} : { 'code-review-code': word };
    const run = { id: 1, key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: 'new' } as RunEntity;
    const stats = [
      { id: 1, step: 'code-review', attemptId: 'old' },
      { id: 2, step: 'code-review', attemptId: 'new' },
    ] as StepStatEntity[];
    const steps = (await phases(run, stats, [], rowsOf(words))).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')!;
  }

  it('shows a reviewer that ended in the older attempt with no decision as failed', async () => {
    const chip = await chipOf('failed');
    expect(chip).toMatchObject({ status: 'failed', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });

  it('shows a reviewer with no row as idle', async () => {
    const chip = await chipOf(undefined);
    expect(chip).toMatchObject({ status: 'idle', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });

  it('shows the word of a reviewer that answered in the older attempt as done', async () => {
    const chip = await chipOf('done');
    expect(chip).toMatchObject({ status: 'done', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });
});

describe('reviewers of a run on the board', () => {
  const reviewers = async (
    documents: Partial<DocumentEntity>[],
    words: Record<string, string> = {},
  ): Promise<Record<string, string>> => {
    const run = { key: 'K-1', status: 'done', currentStep: 'done' } as RunEntity;
    return statusesOf(await phases(run, [], documents as DocumentEntity[], rowsOf(words)), 'code-review');
  };
  const result = (kind: string, decision: string) => ({
    id: 1,
    kind,
    body: JSON.stringify({ decision, review: 'r', summary: [] }),
  });

  it('shows the three reviewers and the report for a run with no review yet', async () => {
    expect(Object.keys(await reviewers([]))).toEqual([
      'code-review-requirements',
      'code-review-code',
      'code-review-behavior',
      'code-review',
    ]);
  });

  it('shows the five reviewers an old run was reviewed by, each with its stored word', async () => {
    const shown = await reviewers(
      [
        { ...result('review_requirements_result', 'ok'), id: 1 },
        { ...result('review_quality_result', 'return'), id: 2 },
        { ...result('review_security_result', 'ok'), id: 3 },
      ],
      { 'code-review-quality': 'returned', 'code-review-security': 'done' },
    );
    expect(Object.keys(shown)).toEqual([
      'code-review-requirements',
      'code-review-quality',
      'code-review-regressions',
      'code-review-security',
      'code-review-performance',
      'code-review',
    ]);
    expect(shown['code-review-quality']).toBe('returned');
    expect(shown['code-review-security']).toBe('done');
  });
});

describe('reviewer chip from the stored visit', () => {
  const started = new Date(5000).toISOString();

  /** The chip of the code reviewer in a running round, from the word its visit stored (or none when it has no visit). */
  async function chipOf(word: string | undefined): Promise<string | undefined> {
    const words: Record<string, string> = word === undefined ? {} : { 'code-review-code': word };
    const run = {
      id: 1,
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'two',
      stepStartedAt: started,
    } as RunEntity;
    const stats = word
      ? ([
          {
            id: 3,
            step: 'code-review-code',
            attempt: 1,
            model: 'claude-opus-5-5',
            status: word,
            stepStartedAt: started,
          },
        ] as StepStatEntity[])
      : [];
    const steps = (await phases(run, stats, [], rowsOf(words))).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')?.status;
  }

  it.each([
    ['done', 'done'],
    ['returned', 'returned'],
    ['failed', 'failed'],
  ])('shows a reviewer whose visit stored %s as %s', async (word, shown) => {
    expect(await chipOf(word)).toBe(shown);
  });

  it('shows a reviewer whose launch ended and whose visit is not stored yet as running', async () => {
    expect(await chipOf('running')).toBe('running');
  });
});

describe('reviewer chip of a visit that sent work back', () => {
  const chip = async (status: string) => {
    const run = { key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [{ id: 1, step: 'code-review-code', status, killReason: null, attempt: 1 }] as StepStatEntity[];
    const steps = (await phases(run, stats, [], rowsOf({ 'code-review-code': status }))).flatMap(
      (phase) => phase.steps,
    );
    return steps.find((item) => item.name === 'code-review-code')?.status;
  };

  it('shows a returned reviewer as returned, where the visit sent the work back', async () => {
    expect(await chip('returned')).toBe('returned');
  });
});
