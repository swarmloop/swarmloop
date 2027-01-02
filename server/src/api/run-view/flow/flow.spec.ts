import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { LoopEventEntity } from '../../../history/entities';
import type { CheckCommandView } from '../../../contract/api';
import { actionsFor } from '../../../contract/commands/run-actions';
import { REASON } from '../../../contract/states/run-state';
import { REBASE_COUNTER } from '../../../history/visits/loop-detail';
import { BACKLOG_PLANNER_ACTOR, stoppedWords } from '../../../contract/states/state-words';
import { stateColumns, stateOfStatus, storedState, writeRunState } from '../../../history/run-state';
import { parkedConflictIn } from '../../../pipeline/commands/parked-conflict';
import type { LatestRow } from '../../../history/step-status';
import { phases, returns, usageFigures } from './flow';

/** No step has a stored row: every step reads from its stats alone. */
const NO_ROWS: ReadonlyMap<string, LatestRow> = new Map();

/** The newest rows of a run by step name: open while the visit runs, waits or is marked again. */
const rowsOf = (words: Record<string, string>): Map<string, LatestRow> =>
  new Map(
    Object.entries(words).map(([step, status]) => [
      step,
      { status, open: ['preparing', 'running', 'waiting', 'again'].includes(status) },
    ]),
  );

import { HELD_ACTION, reasonText } from '../../../steps/contract/route';
import { failure, reason, resumeState, sentence, stateView } from './waiting';

/** A row as its writer stores it: the state its status and reason give. */
const withState = (row: RunEntity): RunEntity => ({ ...row, ...stateOfStatus(row) });

describe('usage figures', () => {
  it('shows the cost and tokens the run keeps, and the highest peak of its stored visits and the open ones', () => {
    const run = { spentUsd: 1.25, tokens: 300, cpuPeak: 40, memPeak: 900 } as RunEntity;

    expect(usageFigures(run, { cpuPeak: 55, memPeak: 200 })).toEqual({
      usd: 1.25,
      tokens: 300,
      cpuPeak: 55,
      memPeak: 900,
    });
  });
});

describe('failure line', () => {
  it('shows the current pipeline error instead of an older failing test', () => {
    const run = withState({ status: 'failed', currentStep: 'pipeline' } as RunEntity);
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [
      { stepStatId: 1, kind: 'pipeline_log', body: 'result: fail\njob: old-test' },
      { stepStatId: 2, kind: 'error', body: 'CI did not start' },
    ] as DocumentEntity[];
    expect(failure(run, documents, stats)).toEqual({ line: 'CI did not start', leftOut: 0 });
    expect(reason(run, documents, stats)).toBeNull();
  });

  it('keeps the current job log ahead of its generic error', () => {
    const run = withState({ status: 'failed', currentStep: 'pipeline' } as RunEntity);
    const stats = [{ id: 2, step: 'pipeline', killReason: null }] as StepStatEntity[];
    const documents = [
      { stepStatId: 2, kind: 'pipeline_log', body: 'result: fail\nsha: new\njob: test' },
      { stepStatId: 2, kind: 'error', body: 'pipeline failed' },
    ] as DocumentEntity[];
    expect(failure(run, documents, stats)).toEqual({ line: 'result: fail', leftOut: 2 });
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
});

describe('visits of an epic that waits for its tasks', () => {
  let launched = 1;
  const run = { key: 'K-1', status: 'waiting', currentStep: 'checks', activeAttempt: null } as RunEntity;
  const pass = (attempt: number, model: string | null): StepStatEntity =>
    ({ id: attempt, step: 'implement', attempt, model, status: 'done' }) as StepStatEntity;
  const countOf = async (stats: StepStatEntity[]): Promise<number | undefined> =>
    (await phases(run, stats, [], NO_ROWS, [], [], new Set(), () => Promise.resolve(launched)))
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
    (await phases(run, [1, 2, 3, 4, 5, 6].map(visit), [], NO_ROWS, [], [], server))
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
  const stat = (step: string, finishedAt = finished): StepStatEntity =>
    ({ id: 1, step, status: 'done', finishedAt }) as StepStatEntity;
  const steps = ['checks', 'implement', 'code-review', 'commit', 'merge-request', 'pipeline'];
  const stats = steps.map((step) => stat(step));
  const run = { key: 'r', currentStep: 'checks', status: 'waiting', attemptsReview: 1 } as RunEntity;
  const statuses = async (
    words: Record<string, string> = {},
    own = stats,
    current = run,
  ): Promise<Record<string, string>> =>
    Object.fromEntries(
      (await phases(current, own, [], rowsOf(words)))
        .flatMap((phase) => phase.steps)
        .map((step) => [step.name, step.status]),
    );

  it('shows the steps a rebase marked to run again as again, and the others as they ran', async () => {
    const again = { implement: 'done', commit: 'again', 'merge-request': 'again', pipeline: 'again' };
    expect(await statuses(again)).toMatchObject({
      implement: 'done',
      commit: 'again',
      'merge-request': 'again',
      pipeline: 'again',
    });
    const ran = { implement: 'done', commit: 'done', 'merge-request': 'done', pipeline: 'done' };
    expect(await statuses(ran)).toMatchObject({ commit: 'done', 'merge-request': 'done', pipeline: 'done' });
  });

  it('shows a step that ran on the new head as it ran', async () => {
    const own = stats.map((item) => (item.step === 'commit' ? stat('commit', '2026-11-22T02:05:00.000Z') : item));
    expect(await statuses({ commit: 'done', 'merge-request': 'again' }, own)).toMatchObject({
      commit: 'done',
      'merge-request': 'again',
    });
  });

  it('shows the reviewers of a relaunched code review as idle until they have rows, and the steps after it as again', async () => {
    const inReview = { ...run, currentStep: 'code-review' };
    const words = { implement: 'done', commit: 'again', 'merge-request': 'again', pipeline: 'again' };
    expect(await statuses(words, stats, inReview)).toMatchObject({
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
        rowsOf({ commit: 'again', 'merge-request': 'again', pipeline: 'again' }),
        [loop],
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

  it('says where an automatic rebase sent the run, never implement for a clean move', async () => {
    const loop = {
      counter: REBASE_COUNTER,
      reason: 'merge conflict: automatic rebase',
      detail: JSON.stringify({ from: 'pipeline', to: 'checks' }),
      createdAt: finished,
    } as LoopEventEntity;
    const waitingPipeline = stats.map((item) => (item.step === 'pipeline' ? { ...item, status: 'waiting' } : item));
    const shown = (
      await phases({ ...run, attemptsPipeline: 1 }, waitingPipeline, [], rowsOf({ pipeline: 'again' }), [loop])
    )
      .flatMap((phase) => phase.steps)
      .map((step) => [step.name, step.lastOutcome]);
    expect(Object.fromEntries(shown).pipeline).toBe(
      'The target branch moved and the run was rebased; it went on to checks',
    );
  });

  it('leaves the returns and their counts as they were', () => {
    const edges = returns({ ...run, attemptsChecks: 2 }).map((edge) => [edge.counter, edge.count]);
    expect(edges).toEqual([
      ['checks', 2],
      ['review', 1],
    ]);
  });

  it('marks a return worked on when a later attempt of its receiving step started after it', () => {
    const loops = [
      { counter: 'review', reason: 'r', detail: null, createdAt: '2026-11-22T01:50:00.000Z' },
    ] as LoopEventEntity[];
    const stat = (step: string, stepStartedAt: string | null) => ({ step, stepStartedAt }) as StepStatEntity;
    const review = (stats: StepStatEntity[]) =>
      returns(run, loops, [], stats).find((edge) => edge.counter === 'review');

    expect(review([stat('implement', '2026-11-22T02:00:00.000Z')])?.workedOn).toBe(true);
    expect(review([stat('implement', '2026-11-22T01:00:00.000Z')])?.workedOn).toBeUndefined();
    expect(review([stat('implement', null)])?.workedOn).toBeUndefined();
    expect(review([stat('checks', '2026-11-22T02:00:00.000Z')])?.workedOn).toBeUndefined();
    expect(returns(run, [], [], [stat('implement', '2026-11-22T02:00:00.000Z')])[0].workedOn).toBeUndefined();
  });

  it('shows an automatic rebase as a rebase line and no CI line when it is the only history line', () => {
    const loops = [
      {
        counter: REBASE_COUNTER,
        reason: 'merge conflict: automatic rebase',
        detail: null,
        createdAt: '2026-11-22T01:50:00.000Z',
      },
    ] as LoopEventEntity[];

    const edges = returns({ ...run, attemptsPipeline: 1 }, loops);

    expect(edges.find((one) => one.counter === 'pipeline')).toBeUndefined();
    expect(edges.find((one) => one.counter === 'rebase')).toMatchObject({
      count: 1,
      from: 'pipeline',
      words: 'The target branch moved and the run was rebased',
    });
  });
});

describe('returned step note', () => {
  const run = { key: 'r', currentStep: 'implement', status: 'waiting', attemptsChecks: 1 } as RunEntity;
  const stats = [{ id: 5, step: 'checks', status: 'waiting' }] as StepStatEntity[];
  const issues = JSON.stringify([{ id: 'a' }, { id: 'b' }]);
  const documents = [{ stepStatId: 5, kind: 'issues', body: issues }] as DocumentEntity[];
  const noteOf = async (loops: LoopEventEntity[], docs = documents): Promise<(string | undefined)[]> =>
    (await phases(run, stats, docs, rowsOf({ checks: 'returned' }), loops))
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
    const note = (await phases(run, stats, documents, rowsOf({ checks: 'returned' }), loops, rows))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === 'checks')?.returnNote;
    expect(note).toBe('Checks sent it back: lint');
  });

  it('gives no note without an issues document', async () => {
    expect(await noteOf([], [])).toEqual([undefined]);
  });
});

describe('sentence of a stop with its own next step', () => {
  const retryAt = '2026-11-12T14:05:00.000Z';
  const run = (status: string, step: string, code: string, extra: object = {}): RunEntity =>
    ({
      ...stateColumns(
        { currentStep: step, ownerInstance: null, activeAttempt: null },
        { status, reason: { code, message: reasonText(code, 'm'), ...extra } },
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
      message: reasonText('STALLED', 'Stalled 4 times with no reason; Resume to try again'),
    });
    expect(say(stalled)).toBe(`Stalled 4 times with no reason; Resume to try again. ${HELD_ACTION}`);
    expect(resumeState(stalled, [])).toBe('ready');
  });

  it('says what a loop limit block does on any step', () => {
    expect(say(run('waiting', 'plan', 'LOOP_LIMIT'))).toBe(
      `m. ${HELD_ACTION} Automatic retries stopped after 3 attempts. Resume starts another.`,
    );
  });

  it('tells that Resume runs past the spend limit and a higher MAX_RUN_USD goes on by itself', () => {
    expect(say(run('waiting', 'implement', 'SPEND_LIMIT'))).toBe(
      'The run spent as much as MAX_RUN_USD allows. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself.',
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
        `m. ${HELD_ACTION} The rebase stopped at a conflict with the base branch. Resume has the implement agent resolve it; checks and code review judge the resolution, then the open tasks move onto the resolved branch.`,
      );
    });

    it('keeps Replay only and the old sentence for a recreated worktree', () => {
      const documents = stored(null, 'applying');
      expect(parkedConflictIn(documents, blocked)).toBe(false);
      expect(resumeState(blocked, [], { parkedConflict: false })).toBe('blocked');
      expect(said(documents)).toBe(
        `m. ${HELD_ACTION} Replay runs the step again; the reason below says what stopped it.`,
      );
    });
  });
});

describe('sentence of a run that waits for its subtasks', () => {
  const waiting = (code: string, message = 'm', extra: Partial<RunEntity> = {}): RunEntity =>
    withState({
      status: 'waiting',
      currentStep: 'implement',
      stateReason: JSON.stringify({ code, message }),
      ...extra,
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
      'It waits for its parts to finish and goes on by itself. Waiting for subtasks: 0/6 merged · 3 running · 3 waiting',
    );
  });

  it("says the same of an epic that waits in its own words, with the counts once and no sibling's sentence", async () => {
    const epic = waiting('SUBTASK_WAITING', '0/6 merged · 3 running · 3 waiting; next try at 2026-01-01T15:45:00.000Z');
    expect(sentence(epic, [], documents, [], 3)).toBe(
      'It waits for its parts to finish and goes on by itself. Waiting for subtasks: 0/6 merged · 3 running · 3 waiting',
    );
  });

  it('names the sibling a part waits for and says it goes on by itself once that task merges', async () => {
    const part = waiting('SUBTASK_WAITING', 'waiting for Alpha (the policy)', { parentRunId: 9 });
    expect(sentence(part, [], [], [], 3)).toBe(
      'Waiting for Alpha (the policy). It goes on by itself once that task merges.',
    );
  });
});

describe('implement-improve of a split parent', () => {
  const run = { key: 'K-1', status: 'waiting', currentStep: 'checks', activeAttempt: null } as RunEntity;
  const chip = async (stats: Partial<StepStatEntity>[], name: string, words: Record<string, string>) =>
    (await phases(run, stats as StepStatEntity[], [], rowsOf(words)))
      .flatMap((phase) => phase.steps)
      .find((step) => step.name === name);

  it('is listed as skipped with the reason', async () => {
    const step = await chip(
      [{ id: 1, step: 'implement-improve', status: 'skipped', attempt: 1 }],
      'implement-improve',
      { 'implement-improve': 'skipped' },
    );
    expect(step).toMatchObject({ status: 'skipped', note: 'each task checked its own work' });
  });

  it.each(['running', 'failed', 'waiting'])(
    'shows the live state when a returned parent is at implement-improve and %s',
    async (status) => {
      const live = { ...run, status, currentStep: 'implement-improve' };
      const stats = [{ id: 1, step: 'implement-improve', status: 'skipped', attempt: 1 }] as StepStatEntity[];
      const step = (await phases(live, stats, [], rowsOf({ 'implement-improve': status })))
        .flatMap((phase) => phase.steps)
        .find((item) => item.name === 'implement-improve');
      expect(step?.status).toBe(status);
      expect(step?.note).toBeUndefined();
    },
  );

  it('gives a skipped pipeline chip no note', async () => {
    const step = await chip([{ id: 1, step: 'pipeline', status: 'skipped', attempt: 1 }], 'pipeline', {
      pipeline: 'skipped',
    });
    expect(step).toMatchObject({ status: 'skipped' });
    expect(step?.note).toBeUndefined();
  });

  it('has no note when it is not skipped', async () => {
    const step = await chip([{ id: 1, step: 'implement-improve', status: 'ok', attempt: 1 }], 'implement-improve', {
      'implement-improve': 'done',
    });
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
    expect(sentence(run, [{ ...item, holder: 'backlog' }], [], [], 3)).toBe(
      "The backlog's planner has the open questions. You can still answer them here.",
    );
  });

  it("names the epic's planner for a question it holds, also on a run that is no part", () => {
    expect(sentence(run, [{ ...item, holder: 'epic' }], [], [], 3)).toBe(
      "The epic's planner has the open questions. You can still answer them here.",
    );
  });

  it("names the backlog's planner for a part's question that went up", () => {
    const part = { ...run, parentRunId: 1 } as RunEntity;
    expect(sentence(part, [{ ...item, holder: 'backlog' }], [], [], 3)).toBe(
      "The backlog's planner has the open questions. You can still answer them here.",
    );
  });

  it('names each planner that holds a question when they differ', () => {
    expect(
      sentence(
        run,
        [
          { ...item, holder: 'epic' },
          { ...item, id: 'b', holder: 'backlog' },
        ],
        [],
        [],
        3,
      ),
    ).toBe("The epic's planner and the backlog's planner have the open questions. You can still answer them here.");
  });

  it('asks for answers once one open question is for the person', () => {
    expect(
      sentence(
        run,
        [
          { ...item, holder: 'backlog' },
          { ...item, id: 'p', passedOn: 'Yours.' },
        ],
        [],
        [],
        3,
      ),
    ).toBe('Answer the open questions before the run continues.');
  });
});
