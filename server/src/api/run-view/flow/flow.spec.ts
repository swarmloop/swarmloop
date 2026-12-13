import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { reviewLog } from '../../../testing/result-answer';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs';
import fsPromises from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { LoopEventEntity } from '../../../history/entities';
import type { CheckCommandView } from '../../../contract/api';
import { actionsFor } from '../../../contract/commands/run-actions';
import { REASON } from '../../../contract/states/run-state';
import { REBASE_COUNTER } from '../../../history/visits/loop-detail';
import { BACKLOG_PLANNER_ACTOR, stoppedWords } from '../../../contract/states/state-words';
import { stateColumns, stateOfStatus, storedState, writeRunState } from '../../../history/run-state';
import { parkedConflictIn } from '../../../pipeline/commands/parked-conflict';
import type { RelaunchView } from '../../../contract/commands/relaunch';
import { phases, returns, usageFigures } from './flow';
import { reason, resumeState, sentence, stateView } from './waiting';

/** A row as its writer stores it: the state its status and reason give. */
const withState = (row: RunEntity): RunEntity => ({ ...row, ...stateOfStatus(row) });

describe('usage figures', () => {
  it('shows the cost and tokens of the log, and the highest peak of the stored visits and the open ones', () => {
    const stats = [
      { cpuPeak: 40, memPeak: 900, usd: 7, tokensIn: 5, tokensOut: 5 },
      { cpuPeak: 10, memPeak: 100, usd: 7, tokensIn: 5, tokensOut: 5 },
    ] as StepStatEntity[];

    expect(usageFigures(stats, { usd: 1.25, tokens: 300 }, { cpuPeak: 55, memPeak: 200 })).toEqual({
      usd: 1.25,
      tokens: 300,
      cpuPeak: 55,
      memPeak: 900,
    });
  });
});

describe('failure reason', () => {
  it('shows the current pipeline error instead of an older failing test', () => {
    const run = { status: 'failed', currentStep: 'pipeline' } as RunEntity;
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [
      { stepStatId: 1, kind: 'pipeline_log', body: 'result: fail\njob: old-test' },
      { stepStatId: 2, kind: 'error', body: 'CI did not start' },
    ] as DocumentEntity[];
    expect(reason(run, documents, stats)).toBe('CI did not start');
  });

  it('keeps the current job log ahead of its generic error', () => {
    const run = { status: 'failed', currentStep: 'pipeline' } as RunEntity;
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [
      { stepStatId: 2, kind: 'pipeline_log', body: 'result: fail\nsha: new\njob: test' },
      { stepStatId: 2, kind: 'error', body: 'pipeline failed' },
    ] as DocumentEntity[];
    expect(reason(run, documents, stats)).toContain('sha: new');
  });
});

describe('a run waiting on a person', () => {
  const person = (code: string): RunEntity => {
    const row = { currentStep: 'pipeline' } as RunEntity;
    writeRunState(row, { status: 'waiting', reason: { code, message: 'm' } });
    return row;
  };

  it('shows the log of its step as the reason', () => {
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [{ stepStatId: 2, kind: 'pipeline_log', body: 'result: fail\njob: test' }] as DocumentEntity[];
    expect(reason(person('PIPELINE_UNFIXED'), documents, stats)).toContain('job: test');
  });

  it('says why it waits, not where the run continues', () => {
    expect(sentence(person('LOOP_LIMIT'), [], [], [], 3)).toBe(
      'Automatic retries stopped after 3 attempts. Resume starts another.',
    );
    expect(sentence({ ...person('SUBTASK_BLOCKED'), currentStep: 'implement' }, [], [], [], 3)).toBe(
      'This run waits for a person. Fix the cause the reason names, then Resume tries the step again.',
    );
  });
});

describe('return lines', () => {
  it('lists returns from checks, code-review and pipeline in board order', () => {
    const run = { attemptsReview: 1, attemptsPipeline: 2, attemptsChecks: 3 } as RunEntity;
    expect(returns(run).map((edge) => edge.from)).toEqual(['checks', 'code-review', 'pipeline']);
  });
});

describe('return reasons', () => {
  const loops = [
    { counter: 'checks', reason: 'required checks failed', detail: '{"commands":["lint"]}' },
    { counter: 'pipeline', reason: 'old\nline', detail: null },
    { counter: 'pipeline', reason: 'job test failed\nmore', detail: null },
  ] as LoopEventEntity[];

  it('names the failed command for checks and the first line of the latest reason otherwise', () => {
    const run = { attemptsPipeline: 2, attemptsChecks: 1 } as RunEntity;
    expect(returns(run, loops).map((edge) => edge.why)).toEqual(['lint', 'job test failed']);
  });

  it('gives no reason without loop events', () => {
    const run = { attemptsChecks: 1 } as RunEntity;
    expect(returns(run)[0]).not.toHaveProperty('why');
  });
});

describe('return words', () => {
  const at = '2026-11-25T10:00:00.000Z';
  const loops = [
    {
      counter: 'review',
      reason: 'review_requirements,review_quality',
      detail: null,
      createdAt: '2026-11-25T09:00:00.000Z',
    },
    { counter: 'review', reason: 'review_requirements,review_quality,review_regressions', detail: null, createdAt: at },
    {
      counter: 'checks',
      reason: 'required checks failed',
      detail: '{"commands":["npm test --prefix dashboard"]}',
      createdAt: at,
    },
  ] as LoopEventEntity[];
  const rows = [{ command: 'npm test --prefix dashboard', name: 'dashboard tests' }] as CheckCommandView[];
  const run = { attemptsReview: 2, attemptsChecks: 1 } as RunEntity;

  it('says when and why each return happened in words, with its counts as they were', () => {
    expect(returns(run, loops, rows)).toMatchObject([
      { from: 'checks', count: 1, at, words: 'Checks sent it back: dashboard tests' },
      { from: 'code-review', count: 2, at, words: 'Code review sent it back: requirements, quality, regressions' },
    ]);
  });

  it('gives neither without a loop event', () => {
    expect(returns(run)[0]).not.toHaveProperty('words');
    expect(returns(run)[0]).not.toHaveProperty('at');
  });
});

describe('visits of an epic that waits for its tasks', () => {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-visits-'));
  let launched = 1;
  const run = { key: 'K-1', status: 'waiting', currentStep: 'checks', activeAttempt: null } as RunEntity;
  const pass = (attempt: number, model: string | null): StepStatEntity =>
    ({ id: attempt, step: 'implement', attempt, model, status: 'done' }) as StepStatEntity;
  const countOf = async (stats: StepStatEntity[]): Promise<number | undefined> =>
    (await phases(run, stats, [], root, [], undefined, [], undefined, new Set(), () => Promise.resolve(launched)))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === 'implement')?.attempts;

  it('counts only the visits in which an agent ran', async () => {
    expect(await countOf([pass(1, null), pass(2, null), pass(3, 'claude-opus-5-5')])).toBe(1);
    expect(await countOf([pass(1, null), pass(2, null)])).toBe(0);
    expect(await countOf([pass(1, 'm'), pass(2, null), pass(3, 'm')])).toBe(2);
  });

  it('shows no visit for a step whose row counts no launch', async () => {
    launched = 0;
    try {
      expect(await countOf([pass(1, 'm'), pass(2, 'm')])).toBe(0);
    } finally {
      launched = 1;
    }
  });

  it('counts a provider-limit stop and the launch after it as one visit, and a trailing stop as one', async () => {
    const stop = (attempt: number): StepStatEntity => ({
      ...pass(attempt, 'm'),
      status: 'interrupted',
      killReason: 'RUNTIME_LIMIT',
    });
    expect(await countOf([stop(1), pass(1, 'm')])).toBe(1);
    expect(await countOf([pass(1, 'm'), stop(2)])).toBe(2);
    expect(await countOf([stop(1)])).toBe(1);
  });
});

describe('visits of a server step', () => {
  const run = { key: 'K-1', status: 'waiting', currentStep: 'implement' } as RunEntity;
  const visit = (id: number): StepStatEntity =>
    ({ id, step: 'pipeline', attempt: id, model: null, status: 'waiting' }) as StepStatEntity;
  const countOf = async (server: Set<string>): Promise<number | undefined> =>
    (await phases(run, [1, 2, 3, 4, 5, 6].map(visit), [], '/nonexistent', [], undefined, [], undefined, server))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === 'pipeline')?.attempts;

  it('counts the stored visits of a step that runs no agent, with no launch record', async () => {
    expect(await countOf(new Set(['pipeline']))).toBe(6);
  });

  it('keeps an agent step at its agent visits', async () => {
    expect(await countOf(new Set())).toBe(0);
  });
});

describe('steps of an open relaunch', () => {
  const finished = '2026-11-22T01:50:00.000Z';
  const relaunchAt = '2026-11-22T02:00:00.000Z';
  const stat = (step: string, finishedAt = finished): StepStatEntity =>
    ({ id: 1, step, status: 'done', finishedAt }) as StepStatEntity;
  const steps = ['checks', 'implement', 'code-review', 'commit', 'merge-request', 'pipeline'];
  const stats = steps.map((step) => stat(step));
  const relaunch: RelaunchView = {
    at: relaunchAt,
    reason: 'Rebased onto the epic after input merged',
    phases: ['checks', 'ci'],
    steps: ['checks', 'commit', 'merge-request', 'pipeline'],
    open: true,
  };
  const run = { key: 'r', currentStep: 'checks', status: 'waiting', attemptsReview: 1 } as RunEntity;
  const statuses = async (open?: RelaunchView, own = stats): Promise<Record<string, string>> =>
    Object.fromEntries(
      (await phases(run, own, [], '/nonexistent', [], undefined, [], open))
        .flatMap((phase) => phase.steps)
        .map((step) => [step.name, step.status]),
    );

  it('shows the steps the relaunch runs again that have run as will run again, the others as not started', async () => {
    const withoutMergeRequest = stats.filter((item) => item.step !== 'merge-request');
    expect(await statuses(relaunch)).toMatchObject({
      implement: 'done',
      checks: 'waiting',
      commit: 'again',
      'merge-request': 'again',
      pipeline: 'again',
    });
    expect(await statuses(relaunch, withoutMergeRequest)).toMatchObject({ commit: 'again', 'merge-request': 'idle' });
    expect(await statuses(undefined)).toMatchObject({ commit: 'done', 'merge-request': 'done', pipeline: 'done' });
  });

  it('shows a step that ran on the new head as it ran', async () => {
    const own = stats.map((item) => (item.step === 'commit' ? stat('commit', '2026-11-22T02:05:00.000Z') : item));
    expect(await statuses(relaunch, own)).toMatchObject({ commit: 'done', 'merge-request': 'again' });
  });

  it('shows the reviewers, the report and the steps after a relaunched code review as waiting to run', async () => {
    const review = {
      ...relaunch,
      phases: ['code-review', 'ci'],
      steps: ['code-review', 'commit', 'merge-request', 'pipeline'],
    };
    const inReview = { ...run, currentStep: 'code-review' };
    const chips = async (open?: RelaunchView) =>
      Object.fromEntries(
        (await phases(inReview, stats, [], '/nonexistent', [], undefined, [], open))
          .flatMap((phase) => phase.steps)
          .map((step) => [step.name, step.status]),
      );
    expect(await chips(review)).toMatchObject({
      'code-review-requirements': 'idle',
      'code-review-behavior': 'idle',
      'code-review': 'idle',
      commit: 'again',
      'merge-request': 'again',
      pipeline: 'again',
      implement: 'done',
    });
  });

  it('says what a step that will run again did last, and only for such a step', async () => {
    const loop = {
      counter: 'pipeline',
      reason: 'merge conflict: automatic rebase',
      detail: null,
      createdAt: finished,
    } as LoopEventEntity;
    const waitingPipeline = stats.map((item) => (item.step === 'pipeline' ? { ...item, status: 'waiting' } : item));
    const shown = (
      await phases(
        { ...run, attemptsPipeline: 3 },
        waitingPipeline,
        [],
        '/nonexistent',
        [loop],
        undefined,
        [],
        relaunch,
      )
    )
      .flatMap((phase) => phase.steps)
      .map((step) => [step.name, step.lastOutcome]);
    expect(Object.fromEntries(shown)).toMatchObject({
      pipeline: 'CI sent it back: merge conflict: automatic rebase → implement',
      commit: 'done',
      'merge-request': 'done',
    });
    expect(Object.fromEntries(shown).implement).toBeUndefined();
    expect(Object.fromEntries(shown).checks).toBeUndefined();
  });

  it('leaves the returns and their counts as they were', () => {
    const edges = returns({ ...run, attemptsChecks: 2 }).map((edge) => [edge.counter, edge.count]);
    expect(edges).toEqual([
      ['checks', 2],
      ['review', 1],
    ]);
  });

  it('says why the pipeline edge went back when the only history line is an automatic rebase', async () => {
    const loops = [
      {
        counter: REBASE_COUNTER,
        reason: 'merge conflict: automatic rebase',
        detail: null,
        createdAt: '2026-11-22T01:50:00.000Z',
      },
    ] as LoopEventEntity[];

    const edge = returns({ ...run, attemptsPipeline: 1 }, loops).find((one) => one.counter === 'pipeline');

    expect(edge).toMatchObject({ count: 1, words: 'CI sent it back: merge conflict: automatic rebase' });
  });
});

describe('returned step note', () => {
  const run = { key: 'r', currentStep: 'implement', status: 'waiting', attemptsChecks: 1 } as RunEntity;
  const stats = [{ id: 5, step: 'checks', status: 'waiting' }] as StepStatEntity[];
  const issues = JSON.stringify([{ id: 'a' }, { id: 'b' }]);
  const documents = [{ stepStatId: 5, kind: 'issues', body: issues }] as DocumentEntity[];
  const noteOf = async (loops: LoopEventEntity[], docs = documents): Promise<(string | undefined)[]> =>
    (await phases(run, stats, docs, '/nonexistent', loops))
      .flatMap((phase) => phase.steps)
      .filter((step) => step.name === 'checks')
      .map((step) => step.returnNote);

  it('counts the notes of the step visit', async () => {
    expect(await noteOf([])).toEqual(['2 notes']);
  });

  it('names the failed command for checks', async () => {
    const loops = [{ counter: 'checks', reason: 'x', detail: '{"commands":["lint"]}' }] as LoopEventEntity[];
    expect(await noteOf(loops)).toEqual(['Checks sent it back: checks']);
  });

  it('names the failed command by its short name in words', async () => {
    const loops = [{ counter: 'checks', reason: 'x', detail: '{"commands":["lint --all"]}' }] as LoopEventEntity[];
    const rows = [{ command: 'lint --all', name: 'lint' }] as CheckCommandView[];
    const note = (await phases(run, stats, documents, '/nonexistent', loops, undefined, rows))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === 'checks')?.returnNote;
    expect(note).toBe('Checks sent it back: lint');
  });

  it('gives no note without an issues document', async () => {
    expect(await noteOf([], [])).toEqual([undefined]);
  });
});

describe('reviewer chip in a later round', () => {
  const finished = reviewLog('ok');

  /** Ids sort opposite to age: 'zzz' is round 1, 'aaa' is round 2. */
  async function chipOf(roundTwoOutput: string | null): Promise<{ status: string; attempts: number }> {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chip-'));
    mkdirSync(join(root, 'data'));
    const first = join(root, 'data', 'K-1-code-review-code-zzz-output.txt');
    writeFileSync(first, finished);
    utimesSync(first, new Date(1000), new Date(1000));
    if (roundTwoOutput !== null) {
      const second = join(root, 'data', 'K-1-code-review-code-aaa-output.txt');
      writeFileSync(second, roundTwoOutput);
      utimesSync(second, new Date(2000), new Date(2000));
    }
    const run = {
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'aaa',
      stepStartedAt: new Date(2000).toISOString(),
    } as RunEntity;
    const flow = await phases(run, [], [], root);
    const step = flow.flatMap((phase) => phase.steps).find((item) => item.name === 'code-review-code');
    return { status: step!.status, attempts: step!.attempts };
  }

  it('does not show the decision of round 1 before round 2 has written anything', async () => {
    expect((await chipOf(null)).status).not.toBe('done');
  });

  it('shows only the running attempt', async () => {
    expect((await chipOf('process started\nthinking\n')).status).toBe('running');
  });

  it('lists no folder when the run has attempt rows, and shows the same chip', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chip-rows-'));
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'K-1-code-review-code-zzz-output.txt'), finished);
    writeFileSync(join(root, 'data', 'K-1-code-review-code-aaa-output.txt'), 'process started\nthinking\n');
    const run = {
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'aaa',
      stepStartedAt: new Date(2000).toISOString(),
    } as RunEntity;
    const listing = jest.spyOn(fsPromises, 'readdir');
    try {
      const flow = await phases(run, [{ attemptId: 'zzz', step: 'code-review' }] as StepStatEntity[], [], root);
      const step = flow.flatMap((phase) => phase.steps).find((item) => item.name === 'code-review-code');
      expect(step!.status).toBe('running');
      expect(listing).not.toHaveBeenCalled();
    } finally {
      listing.mockRestore();
    }
  });
});

describe('reviewer chip of a limited reviewer', () => {
  it('shows a reviewer that a provider limit stopped as waiting, not failed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chip-limit-'));
    mkdirSync(join(root, 'data'));
    const run = { key: 'K-1', status: 'waiting', currentStep: 'code-review', activeAttempt: null } as RunEntity;
    const stats = [
      { id: 1, step: 'code-review-code', status: 'interrupted', killReason: 'RUNTIME_LIMIT', attempt: 1 },
    ] as StepStatEntity[];
    const step = (await phases(run, stats, [], root))
      .flatMap((phase) => phase.steps)
      .find((item) => item.name === 'code-review-code');
    expect(step?.status).toBe('waiting');
  });
});

describe('chips of a code-review that is preparing', () => {
  async function reviewChips(
    run: Partial<RunEntity>,
    logs: Record<string, string> = {},
  ): Promise<Record<string, string>> {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chip-preparing-'));
    mkdirSync(join(root, 'data'));
    for (const [name, body] of Object.entries(logs)) {
      writeFileSync(join(root, 'data', `K-1-${name}-aaa-output.txt`), body);
    }
    const flow = await phases(
      { key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'aaa', ...run } as RunEntity,
      [],
      [],
      root,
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

  it('shows no card as preparing once a reviewer has started', async () => {
    const chips = await reviewChips({}, { 'code-review-code': 'starting\n' });

    expect(Object.values(chips)).not.toContain('preparing');
    expect(chips['code-review-requirements']).toBe('running');
  });

  it('keeps a card idle when the run is not in code-review', async () => {
    expect((await reviewChips({ currentStep: 'implement' }))['code-review-code']).toBe('idle');
  });
});

describe('chips of a second code-review round', () => {
  const finished = (decision: 'ok' | 'return') => reviewLog(decision);
  const ANGLES = ['requirements', 'code', 'behavior'];
  const roundOne = new Date(1000);
  const roundTwo = new Date(5000);

  /** Round 1 returned on every angle and the report; round 2 has written the given logs. */
  async function chips(logs: Record<string, string>): Promise<Record<string, string>> {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-chip-round-'));
    mkdirSync(join(root, 'data'));
    const write = (name: string, attempt: string, body: string, at: Date) => {
      const file = join(root, 'data', `K-1-${name}-${attempt}-output.txt`);
      writeFileSync(file, body);
      utimesSync(file, at, at);
    };
    for (const name of [...ANGLES.map((angle) => `code-review-${angle}`), 'code-review-report']) {
      write(name, 'one', finished('return'), roundOne);
    }
    for (const [name, body] of Object.entries(logs)) {
      write(name, 'two', body, new Date(6000));
    }
    const documents = [
      ...ANGLES.map((angle) => ({ stepStatId: 1, kind: `review_${angle}`, body: 'old\ndecision: return\n' })),
      { stepStatId: 1, kind: 'review_report', body: 'old\ndecision: return\n' },
    ] as DocumentEntity[];
    const stats = [
      { id: 1, step: 'code-review', attempt: 1, status: 'waiting', stepStartedAt: roundOne.toISOString() },
    ] as StepStatEntity[];
    const run = {
      key: 'K-1',
      status: 'running',
      currentStep: 'code-review',
      activeAttempt: 'two',
      stepStartedAt: roundTwo.toISOString(),
    } as RunEntity;
    const steps =
      (await phases(run, stats, documents, root)).find((phase) => phase.phase === 'code-review')?.steps ?? [];
    return Object.fromEntries(steps.map((step) => [step.name, step.status]));
  }

  const NOT_YET = ['returned', 'failed', 'waiting', 'done', 'idle'];

  it('shows every reviewer and the report as preparing before anything is written in round 2', async () => {
    expect(new Set(Object.values(await chips({})))).toEqual(new Set(['preparing']));
  });

  it('shows a reviewer that is still starting, and the others, as running, not as round 1 left them', async () => {
    const shown = await chips({ 'code-review-code': 'starting\n' });
    expect(Object.values(shown).filter((status) => NOT_YET.includes(status))).toEqual([]);
    expect(shown['code-review-code']).toBe('running');
    expect(shown['code-review']).toBe('running');
  });

  it('shows only the reviewer that decided in round 2 as decided, and the report as running', async () => {
    const shown = await chips({ 'code-review-code': finished('ok'), 'code-review-behavior': 'thinking\n' });
    expect(shown['code-review-code']).toBe('done');
    expect(shown['code-review-behavior']).toBe('running');
    expect(shown['code-review-requirements']).toBe('running');
    expect(shown['code-review']).toBe('running');
  });

  it('shows a reviewer that returned in round 2 as returned and the report as done once all decided', async () => {
    const logs = Object.fromEntries(ANGLES.map((angle) => [`code-review-${angle}`, finished('ok')]));
    logs['code-review-code'] = finished('return');
    const shown = await chips({ ...logs, 'code-review-report': finished('ok') });
    expect(shown['code-review-code']).toBe('returned');
    expect(shown['code-review-requirements']).toBe('done');
    expect(shown['code-review']).toBe('done');
  });
});

describe('reviewers of a run on the board', () => {
  const reviewers = async (documents: Partial<DocumentEntity>[]): Promise<Record<string, string>> => {
    const run = { key: 'K-1', status: 'done', currentStep: 'done' } as RunEntity;
    const steps = (await phases(run, [], documents as DocumentEntity[], '/nonexistent'))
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

describe('sentence of a stop with its own next step', () => {
  const retryAt = '2026-11-12T14:05:00.000Z';
  const run = (status: string, step: string, code: string, extra: object = {}): RunEntity =>
    ({
      ...stateColumns(
        { currentStep: step, ownerInstance: null, activeAttempt: null },
        { status, reason: { code, message: 'm', ...extra } },
      ),
    }) as RunEntity;
  const say = (entity: RunEntity): string => sentence(entity, [], [], [], 3);

  it.each([
    ['HOST_UNAVAILABLE', 'A host did not answer.'],
    ['DOCKER_UNAVAILABLE', 'Docker did not answer.'],
  ])('says %s is tried again by itself at the stored time, also on a loop step', (code, start) => {
    expect(say(run('waiting', 'pipeline', code, { retryAt }))).toBe(
      `${start} The step is tried again by itself at ${retryAt}. Resume tries now.`,
    );
  });

  it('says the message of a stalled run as it is', () => {
    const stalled = run('waiting', 'implement', 'STALLED', {
      message: 'Stalled 4 times with no reason; Resume to try again',
    });
    expect(say(stalled)).toBe('Stalled 4 times with no reason; Resume to try again');
    expect(resumeState(stalled, [])).toBe('ready');
  });

  it('says what a loop limit block does on any step', () => {
    expect(say(run('waiting', 'plan', 'LOOP_LIMIT'))).toBe(
      'Automatic retries stopped after 3 attempts. Resume starts another.',
    );
  });

  it('tells that Resume runs past the spend limit and a higher MAX_RUN_USD goes on by itself', () => {
    expect(say(run('waiting', 'implement', 'SPEND_LIMIT'))).toBe(
      'The run spent as much as MAX_RUN_USD allows. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself.',
    );
  });

  it('says what the person does for a wait with no sentence of its own, such as one an old run stored for the retired call budget', () => {
    const sentence = say(run('waiting', 'implement', 'DID_NOT_FIT'));
    expect(sentence).not.toContain('agent-call budget');
    expect(sentence).toBe(
      'This run waits for a person. Fix the cause the reason names, then Resume tries the step again.',
    );
  });

  it('says who to look at when a pipeline failure stays unfixed', () => {
    expect(say(run('waiting', 'pipeline', 'PIPELINE_UNFIXED'))).toContain(
      'failed twice on the same commit and the agent changed nothing',
    );
  });

  it('says the stored reason of a skipped run, with no older error beside it', () => {
    const skipped = run('done', 'commit', 'SKIPPED', { message: 'skipped by its epic: nothing left to do' });
    const documents = [{ stepStatId: 1, kind: 'error', body: 'nothing to commit' }] as DocumentEntity[];
    expect(say(skipped)).toBe('skipped by its epic: nothing left to do');
    const { state, outcome } = storedState(skipped);
    expect(actionsFor(state, REASON.skipped, { outcome })).toEqual([]);
    expect(reason(skipped, documents, [{ id: 1, step: 'commit', killReason: null }] as StepStatEntity[])).toBeNull();
  });

  it('says the renderer did not answer, in the words of its wait, while docker answers', () => {
    const message = 'the renderer did not answer: connection refused; next try at later';
    expect(say(run('waiting', 'checks', 'DOCKER_UNAVAILABLE', { message, retryAt }))).toBe(
      'The renderer did not answer: connection refused; next try at later. Resume tries now.',
    );
  });

  it('reads a docker block stored before this change as the wait it is: a next try, and Resume tries now', () => {
    expect(say(run('waiting', 'prepare', 'DOCKER_UNAVAILABLE'))).toBe(
      'Docker did not answer. The step is tried again by itself. Resume tries now.',
    );
  });

  it('offers a planned run no action while a run that waits for another reason keeps its actions', () => {
    const planned = stateView(run('waiting', 'requirements', REASON.notStarted), {});
    expect(planned.actions).toEqual([]);
    expect(stateView(run('waiting', 'implement', REASON.checkFailed), {}).actions).toContain('replay');
  });

  it('says who stopped a stopped run and until what, in the words of its reason', () => {
    const stopped = run('stopped', 'implement', 'STOPPED', { by: 'ann' });
    expect(say(stopped)).toBe(stoppedWords('ann'));
    const byPlanner = say(run('stopped', 'implement', 'STOPPED', { by: BACKLOG_PLANNER_ACTOR }));
    expect(byPlanner).toBe(stoppedWords(BACKLOG_PLANNER_ACTOR));
    expect(byPlanner).toContain('Stopped by the backlog planner');
    expect(say(run('failed', 'implement', 'STOPPED'))).toBe(stoppedWords());
    expect(say(run('stopped', 'implement', 'STOPPED', { by: 'ann' }))).toContain(
      "Only a person's Resume starts it again",
    );
  });

  describe('a REBASE_CONFLICT block', () => {
    const blocked = { ...run('waiting', 'implement', 'REBASE_CONFLICT'), generation: 2 };
    const journalOf = (checkpoint: string) =>
      JSON.stringify({ app: { path: '/w', branch: 'b', checkpoint, generation: 2 } });
    const stored = (marker: string | null, checkpoint: string): DocumentEntity[] =>
      [
        ...(marker ? [{ kind: 'rebase_conflict', body: marker }] : []),
        { kind: 'rebase_journal', body: journalOf(checkpoint) },
      ] as DocumentEntity[];
    const said = (documents: DocumentEntity[]) => sentence(blocked, [], documents, [], 3);

    it('offers Resume and says what it does when the rebase is parked for implement', () => {
      const documents = stored('pending-implement\n', 'conflict');
      const parked = parkedConflictIn(documents, blocked);
      expect(parked).toBe(true);
      expect(actionsFor('waiting', 'REBASE_CONFLICT', { parkedConflict: parked })).toEqual([
        'resume',
        'replay',
        'rebase',
      ]);
      expect(resumeState(blocked, [], { parkedConflict: parked })).toBe('ready');
      expect(said(documents)).toBe(
        'The rebase stopped at a conflict with the base branch. Resume has the implement agent resolve it; checks and code review judge the resolution, then the open tasks move onto the resolved branch.',
      );
    });

    it('keeps Replay only and the old sentence for a recreated worktree', () => {
      const documents = stored(null, 'applying');
      expect(parkedConflictIn(documents, blocked)).toBe(false);
      expect(resumeState(blocked, [], { parkedConflict: false })).toBe('blocked');
      expect(said(documents)).toBe(
        'This run waits for a person. Fix the cause the reason names, then Replay runs the step again.',
      );
    });
  });
});

describe('sentence of a run that waits for its subtasks', () => {
  const waiting = (code: string): RunEntity =>
    withState({
      status: 'waiting',
      currentStep: 'implement',
      stateReason: JSON.stringify({ code, message: 'm' }),
    } as RunEntity);
  const tasks = [...Array(6).keys()].map((index) => ({
    id: `t${index}`,
    title: `Task ${index}`,
    depends: [],
    status: index < 3 ? 'running' : 'waiting',
  }));
  const documents = [{ kind: 'subtasks', body: JSON.stringify(tasks) }] as DocumentEntity[];

  it('names the counts of a split run that waits for its subtasks', async () => {
    expect(sentence(waiting('SUBTASKS_RUNNING'), [], documents, [], 3)).toBe(
      'Waiting for subtasks: 0/6 merged · 3 running · 3 waiting',
    );
    expect(sentence(waiting('SUBTASK_WAITING'), [], [], [], 3)).toBe(
      'The next continuation implements the approved plan.',
    );
  });
});

describe('implement-improve of a split parent', () => {
  const run = { key: 'K-1', status: 'waiting', currentStep: 'checks', activeAttempt: null } as RunEntity;
  const chip = async (stats: Partial<StepStatEntity>[], name: string) =>
    (await phases(run, stats as StepStatEntity[], [], tmpdir()))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === name);

  it('is listed as skipped with the reason', async () => {
    const step = await chip([{ id: 1, step: 'implement-improve', status: 'skipped', attempt: 1 }], 'implement-improve');
    expect(step).toMatchObject({ status: 'skipped', note: 'each task checked its own work' });
  });

  it.each(['running', 'failed', 'waiting'])(
    'shows the live state when a returned parent is at implement-improve and %s',
    async (status) => {
      const live = { ...run, status, currentStep: 'implement-improve' };
      const stats = [{ id: 1, step: 'implement-improve', status: 'skipped', attempt: 1 }] as StepStatEntity[];
      const step = (await phases(live, stats, [], tmpdir()))
        .flatMap((phase) => phase.steps)
        .find((item) => item.name === 'implement-improve');
      expect(step?.status).toBe(status);
      expect(step?.note).toBeUndefined();
    },
  );

  it('gives a skipped pipeline chip no note', async () => {
    const step = await chip([{ id: 1, step: 'pipeline', status: 'skipped', attempt: 1 }], 'pipeline');
    expect(step).toMatchObject({ status: 'skipped' });
    expect(step?.note).toBeUndefined();
  });

  it('has no note when it is not skipped', async () => {
    const step = await chip([{ id: 1, step: 'implement-improve', status: 'ok', attempt: 1 }], 'implement-improve');
    expect(step?.note).toBeUndefined();
  });
});

describe('a stored spend note on a waiting run', () => {
  const run = { key: 'r', currentStep: 'research', status: 'waiting' } as RunEntity;
  const note = [{ kind: 'spend', body: 'r is over the spend limit. research was not started\n' }] as DocumentEntity[];
  const asked = [{ kind: 'question', answer: '' }] as never[];

  it('holds a run whose step did not start since', () => {
    expect(sentence(run, [], note, [], 3)).toBe('r is over the spend limit. research was not started');
  });

  it('gives way to the normal sentence once the step waited after a resume', () => {
    const stats = [{ id: 1, step: 'research', status: 'waiting' }] as StepStatEntity[];
    expect(sentence(run, asked, note, stats, 3)).toBe('Answer the open questions before the run continues.');
  });
});

describe('sentence of a run whose open questions the backlog planner holds', () => {
  const run = { key: 'r', currentStep: 'research', status: 'waiting' } as RunEntity;
  const item = { kind: 'question', id: 'q', label: 'q', answer: '' } as const;

  it('says the planner has them and the person can still answer', () => {
    expect(sentence(run, [{ ...item, holder: 'planner' }], [], [], 3)).toBe(
      "The backlog's planner has the open questions. You can still answer them here.",
    );
  });

  it('asks for answers once one open question is for the person', () => {
    expect(
      sentence(
        run,
        [
          { ...item, holder: 'planner' },
          { ...item, id: 'p', passedOn: 'Yours.' },
        ],
        [],
        [],
        3,
      ),
    ).toBe('Answer the open questions before the run continues.');
  });
});
