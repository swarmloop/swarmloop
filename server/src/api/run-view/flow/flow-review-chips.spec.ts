import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { checkedSections } from '../../../testing/result-answer';
import { phases } from './flow';
import { NO_REVIEWS, StoredReviews, type StoredReviewer } from './review-reads.spec-helpers';

/** The review a reviewer's visit stores: its result, which its chip reads. */
const reviewResult = (stepStatId: number, angle: string, decision: 'ok' | 'return'): DocumentEntity =>
  ({
    stepStatId,
    kind: `review_${angle}_result`,
    body: JSON.stringify({ decision, review: 'r', summary: [], ...checkedSections(angle) }),
  }) as DocumentEntity;

describe('reviewer chip in a later round', () => {
  /** Round 1 stored its visit with an ok result, 'aaa' is round 2. */
  async function chipOf(roundTwo: StoredReviewer | null): Promise<{ status: string; attempts: number }> {
    const reads = new StoredReviews().store('code-review-code', 'zzz', { launched: true, ended: true });
    if (roundTwo) reads.store('code-review-code', 'aaa', roundTwo);
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'aaa' } as RunEntity;
    const roundOne = [
      { id: 1, step: 'code-review-code', attempt: 1, status: 'done', stepStartedAt: 'round one' },
    ] as StepStatEntity[];
    const flow = await phases(run, roundOne, [reviewResult(1, 'code', 'ok')], reads);
    const step = flow.flatMap((phase) => phase.steps).find((item) => item.name === 'code-review-code');
    return { status: step!.status, attempts: step!.attempts };
  }

  it('does not show the decision of round 1 before round 2 has launched anything', async () => {
    expect((await chipOf(null)).status).not.toBe('done');
  });

  it('shows only the running attempt', async () => {
    expect((await chipOf({ launched: true })).status).toBe('running');
  });
});

describe('reviewer chip of a limited reviewer', () => {
  it('shows a reviewer that a provider limit stopped as waiting, not failed', async () => {
    const run = { key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [
      { id: 1, step: 'code-review-code', status: 'interrupted', killReason: 'RUNTIME_LIMIT', attempt: 1 },
    ] as StepStatEntity[];
    const step = (await phases(run, stats, [], NO_REVIEWS))
      .flatMap((phase) => phase.steps)
      .find((item) => item.name === 'code-review-code');
    expect(step?.status).toBe('waiting');
  });
});

describe('chips of a code-review that is preparing', () => {
  async function reviewChips(run: Partial<RunEntity>, reads = new StoredReviews()): Promise<Record<string, string>> {
    const flow = await phases(
      { id: 1, key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'aaa', ...run } as RunEntity,
      [],
      [],
      reads,
    );
    const steps = flow.find((phase) => phase.phase === 'code-review')?.steps ?? [];
    return Object.fromEntries(steps.map((step) => [step.name, step.status]));
  }

  it('shows every reviewer and the report as preparing, never idle, right after checks end', async () => {
    const chips = await reviewChips({});

    expect(Object.keys(chips).length).toBeGreaterThan(2);
    expect(Object.values(chips).filter((status) => status === 'idle')).toEqual([]);
    expect(chips['code-review-code']).toBe('preparing');
    expect(chips['code-review']).toBe('preparing');
  });

  it('shows no card as preparing once a reviewer has launched', async () => {
    const chips = await reviewChips({}, new StoredReviews().store('code-review-code', 'aaa', { launched: true }));

    expect(Object.values(chips)).not.toContain('preparing');
    expect(chips['code-review-requirements']).toBe('running');
  });

  it('keeps a card idle when the run is not in code-review', async () => {
    expect((await reviewChips({ currentStep: 'implement' }))['code-review-code']).toBe('idle');
  });
});

describe('chips of a second code-review round', () => {
  const ANGLES = ['requirements', 'code', 'behavior'];
  const roundOne = new Date(1000);
  const roundTwo = new Date(5000);
  const NAMES = [...ANGLES.map((angle) => `code-review-${angle}`), 'code-review-report'];

  /** What round 2 has stored of a reviewer: its events, and the decision its visit holds once the visit is stored. */
  type Stored = StoredReviewer & { decision?: 'ok' | 'return' };

  /** Round 1 returned on every angle and the report; round 2 has stored the given reviewers. */
  async function chips(second: Record<string, Stored>): Promise<Record<string, string>> {
    const reads = new StoredReviews();
    for (const name of NAMES) {
      reads.store(name, 'one', { launched: true, ended: true });
    }
    const documents = [
      ...ANGLES.map((angle) => ({ stepStatId: 1, kind: `review_${angle}`, body: 'old\ndecision: return\n' })),
      { stepStatId: 1, kind: 'review_report', body: 'old\ndecision: return\n' },
    ] as DocumentEntity[];
    const stats = [
      { id: 1, step: 'code-review', attempt: 1, status: 'waiting', stepStartedAt: roundOne.toISOString() },
    ] as StepStatEntity[];
    for (const [index, [name, { decision, ...events }]] of Object.entries(second).entries()) {
      reads.store(name, 'two', events);
      if (decision && name !== 'code-review-report') {
        const id = 10 + index;
        stats.push({
          id,
          step: name,
          attempt: 1,
          status: 'done',
          stepStartedAt: roundTwo.toISOString(),
        } as StepStatEntity);
        documents.push(reviewResult(id, name.slice('code-review-'.length), decision));
      }
    }
    if (second['code-review-report']?.decision) {
      stats.push({ id: 20, step: 'code-review', attemptId: 'two', status: 'done' } as StepStatEntity);
      documents.push(
        ...Object.entries(second).flatMap(([name, { decision }]) =>
          decision && name !== 'code-review-report'
            ? [reviewResult(20, name.slice('code-review-'.length), decision)]
            : [],
        ),
      );
    }
    const run = {
      id: 1,
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'two',
      stepStartedAt: roundTwo.toISOString(),
    } as RunEntity;
    const steps =
      (await phases(run, stats, documents, reads)).find((phase) => phase.phase === 'code-review')?.steps ?? [];
    return Object.fromEntries(steps.map((step) => [step.name, step.status]));
  }

  const NOT_YET = ['returned', 'failed', 'waiting', 'done', 'idle'];
  const decided = (decision: 'ok' | 'return'): Stored => ({ launched: true, ended: true, decision });

  it('shows every reviewer and the report as preparing before anything is launched in round 2', async () => {
    expect(new Set(Object.values(await chips({})))).toEqual(new Set(['preparing']));
  });

  it('shows a reviewer that was admitted and not launched as preparing, and the others, as running', async () => {
    const shown = await chips({
      'code-review-code': { launched: true },
      'code-review-behavior': { called: true },
    });
    expect(Object.values(shown).filter((status) => NOT_YET.includes(status))).toEqual([]);
    expect(shown['code-review-code']).toBe('running');
    expect(shown['code-review-behavior']).toBe('preparing');
    expect(shown['code-review']).toBe('running');
  });

  it('walks one reviewer through preparing, running and done from its stored events alone', async () => {
    const code = 'code-review-code';
    const rest = { 'code-review-requirements': { launched: true }, 'code-review-behavior': { launched: true } };
    expect((await chips({ ...rest, [code]: { called: true } }))[code]).toBe('preparing');
    expect((await chips({ ...rest, [code]: { launched: true } }))[code]).toBe('running');
    expect((await chips({ ...rest, [code]: decided('ok') }))[code]).toBe('done');
    expect((await chips({ ...rest, [code]: decided('return') }))[code]).toBe('returned');
  });

  it('shows only the reviewer that decided in round 2 as decided, and the report as running', async () => {
    const shown = await chips({ 'code-review-code': decided('ok'), 'code-review-behavior': { launched: true } });
    expect(shown['code-review-code']).toBe('done');
    expect(shown['code-review-behavior']).toBe('running');
    expect(shown['code-review-requirements']).toBe('running');
    expect(shown['code-review']).toBe('running');
  });

  it('shows a reviewer that returned in round 2 as returned and the report as returned once all decided', async () => {
    const all = Object.fromEntries(ANGLES.map((angle) => [`code-review-${angle}`, decided('ok')]));
    all['code-review-code'] = decided('return');
    const shown = await chips({ ...all, 'code-review-report': decided('ok') });
    expect(shown['code-review-code']).toBe('returned');
    expect(shown['code-review-requirements']).toBe('done');
    expect(shown['code-review']).toBe('returned');
  });

  it('shows the report as done once all decided ok, and as running while its visit is not stored', async () => {
    const all = Object.fromEntries(ANGLES.map((angle) => [`code-review-${angle}`, decided('ok')]));
    expect((await chips({ ...all, 'code-review-report': decided('ok') }))['code-review']).toBe('done');
    expect((await chips({ ...all, 'code-review-report': { launched: true, ended: true } }))['code-review']).toBe(
      'running',
    );
  });
});

describe('reviewer chip after the round ended', () => {
  /** The run waits with no active attempt; the reviewer has no stat of its own, only the code-review step's attempt 'old'. */
  async function chipOf(stored: StoredReviewer, decision?: 'ok' | 'return'): Promise<string> {
    const reads = new StoredReviews().store('code-review-code', 'old', stored);
    const run = { id: 1, key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [{ id: 1, step: 'code-review', attemptId: 'old' }] as StepStatEntity[];
    const documents = decision ? [reviewResult(1, 'code', decision)] : [];
    const steps = (await phases(run, stats, documents, reads)).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')!.status;
  }

  it('shows the decision the reviewer answered in the last known attempt', async () => {
    expect(await chipOf({ launched: true, ended: true }, 'ok')).toBe('done');
  });

  it('shows a reviewer that ended without a decision as failed', async () => {
    expect(await chipOf({ launched: true, ended: true })).toBe('failed');
  });
});

describe('reviewer chip seen only through an older attempt', () => {
  /** A newer attempt 'new' is active; the reviewer has no stat of its own, and was stored only under attempt 'old'. */
  async function chipOf(stored: StoredReviewer | null, decision?: 'ok' | 'return') {
    const reads = new StoredReviews();
    if (stored) reads.store('code-review-code', 'old', stored);
    const run = { id: 1, key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: 'new' } as RunEntity;
    const stats = [
      { id: 1, step: 'code-review', attemptId: 'old' },
      { id: 2, step: 'code-review', attemptId: 'new' },
    ] as StepStatEntity[];
    const documents = decision ? [reviewResult(1, 'code', decision)] : [];
    const steps = (await phases(run, stats, documents, reads)).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')!;
  }

  it('shows a reviewer that launched and ended in the older attempt with no decision as failed', async () => {
    const chip = await chipOf({ launched: true, ended: true });
    expect(chip).toMatchObject({ status: 'failed', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });

  it('shows a reviewer stored in neither attempt as idle', async () => {
    const chip = await chipOf(null);
    expect(chip).toMatchObject({ status: 'idle', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });

  it('shows the decision of a reviewer that launched in the older attempt as done', async () => {
    const chip = await chipOf({ launched: true }, 'ok');
    expect(chip).toMatchObject({ status: 'done', attempts: 0 });
    expect(chip).not.toHaveProperty('note');
  });
});

describe('reviewers of a run on the board', () => {
  const reviewers = async (documents: Partial<DocumentEntity>[]): Promise<Record<string, string>> => {
    const run = { key: 'K-1', status: 'done', currentStep: 'done' } as RunEntity;
    const steps = (await phases(run, [], documents as DocumentEntity[], NO_REVIEWS))
      .filter((phase) => phase.phase === 'code-review')
      .flatMap((phase) => phase.steps);
    return Object.fromEntries(steps.map((step) => [step.name, step.status]));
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

  it('shows the five reviewers an old run was reviewed by, each with its stored decision', async () => {
    const shown = await reviewers([
      { ...result('review_requirements_result', 'ok'), id: 1 },
      { ...result('review_quality_result', 'return'), id: 2 },
      { ...result('review_security_result', 'ok'), id: 3 },
    ]);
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
  /** Each runtime's own stream shape, saying the opposite of what its reviewer stored. */
  const RUNTIMES: [string, string, string[]][] = [
    ['Claude Code', 'claude-opus-5-5', ['{"type":"result","subtype":"success","result":"decision: return"}']],
    ['Codex', 'gpt-5.5-codex', ['{"type":"item.completed","item":{"type":"agent_message","text":"decision: return"}}']],
    ['Cursor', 'composer-2', []],
  ];
  const OUTCOMES: ['ok' | 'return' | null, string][] = [
    ['ok', 'done'],
    ['return', 'returned'],
    [null, 'failed'],
  ];

  /** The chip of the code reviewer in a running round whose launch ended, with the visit it stored if it did. */
  async function chipOf(stored: { model: string; decision: 'ok' | 'return' | null; said: string[] } | null) {
    const reads = new StoredReviews().store('code-review-code', 'two', {
      launched: true,
      ended: true,
      said: stored?.said,
    });
    const run = {
      id: 1,
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'two',
      stepStartedAt: started,
    } as RunEntity;
    const stats = stored
      ? ([
          {
            id: 3,
            step: 'code-review-code',
            attempt: 1,
            model: stored.model,
            status: stored.decision ? 'done' : 'failed',
            stepStartedAt: started,
          },
        ] as StepStatEntity[])
      : [];
    const documents = stored?.decision ? [reviewResult(3, 'code', stored.decision)] : [];
    const steps = (await phases(run, stats, documents, reads)).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')!.status;
  }

  it.each(
    RUNTIMES.flatMap(([runtime, model, said]) =>
      OUTCOMES.map(([decision, shown]) => [runtime, model, said, decision, shown] as const),
    ),
  )(
    'shows a %s reviewer (%s) by its stored review, whatever its log says: %j then %s',
    async (_runtime, model, said, decision, shown) => {
      expect(await chipOf({ model, decision, said })).toBe(shown);
    },
  );

  it('shows a reviewer whose launch ended and whose visit is not stored yet as running', async () => {
    expect(await chipOf(null)).toBe('running');
  });
});

describe('reviewer chip of a visit that sent work back', () => {
  const chip = async (status: string) => {
    const run = { key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [{ id: 1, step: 'code-review-code', status, killReason: null, attempt: 1 }] as StepStatEntity[];
    const steps = (await phases(run, stats, [], NO_REVIEWS)).flatMap((phase) => phase.steps);
    return steps.find((item) => item.name === 'code-review-code')?.status;
  };

  it('shows a returned reviewer as a waiting one', async () => {
    expect(await chip('returned')).toBe('waiting');
    expect(await chip('returned')).toBe(await chip('waiting'));
  });
});
