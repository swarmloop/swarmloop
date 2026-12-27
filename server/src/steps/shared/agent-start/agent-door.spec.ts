import 'reflect-metadata';
import { mkdir, mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../../config/env/env';
import { root } from '../../../history/files/run-paths';
import { seededBoot } from '../../../api/runs-boot.spec-helpers';
import { RunStop } from '../../../agent/run/stop';
import { StepStopped } from '../../../agent/run/step-stopped';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON, STOP_NOTE } from '../../../contract/states/run-state';
import { ARTIFACTS } from '../../contract/artifacts';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedCall, seedTexts, seedTurnCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { AgentExchangeEntity, DocumentEntity, StepStatEntity } from '../../../history/entities';
import type { RunEntity } from '../../../history/entities';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState, writeRunState } from '../../../history/run-state';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import { doorAround } from '../../../testing/agent-door.spec-helpers';
import { save } from '../../../testing/runs.spec-helpers';
import type { OpenedStep } from '../../step-run';
import type { AgentDoor } from './agent-door';
import type { AgentLaunchRequest } from './agent-launch-request';
import type { LaunchResult } from '../visits/result-exchange';
import { refusedRoute, StartRefused, WRITE_REFUSAL } from './start-refused';
import type { OutsideStart } from './start-refused';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { renderQuestions } from '../../research/record';
import { renderAnswers } from '../questions/answers';

type App = Awaited<ReturnType<typeof seededBoot>>;

/** Stores a visit of the run, with the errors its answer was refused for as its answer-errors document. */
async function saveVisit(
  app: App,
  run: { id: number },
  visit: { step: string; attemptId: string; status: string; errors?: string[] },
): Promise<StepStatEntity> {
  const now = new Date().toISOString();
  const stat = Object.assign(new StepStatEntity(), {
    runId: run.id,
    step: visit.step,
    attempt: 1,
    attemptId: visit.attemptId,
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    status: visit.status,
  });
  await app.get(VisitRepository).saveStat(stat);
  if (visit.errors?.length) {
    await app
      .get(DataSource)
      .getRepository(DocumentEntity)
      .insert({
        runId: run.id,
        stepStatId: stat.id,
        kind: ARTIFACTS.answerErrors.kind,
        attempt: 1,
        body: ARTIFACTS.answerErrors.format(visit.errors),
        path: 'answer-errors.md',
        createdAt: now,
      });
  }
  return stat;
}

/** Fills the run with what the door does not compare: a plan and a handoff, and answer errors of two other visits. */
async function holdOtherDocuments(app: App, run: RunEntity): Promise<void> {
  const documents = app.get(DocumentRepository);
  await documents.putDocument(run, 'plan', 'a plan body');
  await documents.putDocument(run, 'handoff', 'a handoff body');
  await saveVisit(app, run, {
    step: 'implement',
    attemptId: 'attempt-9',
    status: 'failed',
    errors: ['implement error'],
  });
  await saveVisit(app, run, { step: 'plan', attemptId: 'attempt-0', status: 'failed', errors: ['earlier plan error'] });
}

async function setup(env: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'swarmloop-agent-door-'));
  const app = await seededBoot(dir, undefined, undefined, env);
  const runs = app.get(RunRepository);
  const run = await save(runs, 'proj-1', 'implement', 'waiting');
  const launched: AgentLaunchRequest[] = [];
  const events: string[] = [];
  const refusals: string[] = [];
  const door: AgentDoor = doorAround(app, {
    launch: async (request) => {
      launched.push(request);
      events.push('launch');
      return {} as LaunchResult;
    },
    refused: async (_request, reason) => void refusals.push(reason),
  });
  const request = (tools: AgentLaunchRequest['tools'] = 'read'): AgentLaunchRequest =>
    ({
      key: run.key,
      step: 'plan',
      tools,
      run: { id: run.id, spentUsd: 0, agentCalls: 0, activeAttempt: null },
    }) as never;
  const start = (by: OutsideStart['by'], texts: string[] = ['same']): OutsideStart => ({
    step: 'plan',
    by,
    plannerLevel: 0,
    input: { texts },
  });
  /** The visit an earlier start stored: its exchange holds the last words, and the start row links it. */
  const store = async (startId: string, words: string, status = 'done', errors: string[] = []) => {
    const now = new Date().toISOString();
    const stat = await saveVisit(app, run, { step: 'plan', attemptId: 'attempt-1', status, errors });
    const data = app.get(DataSource);
    const { identifiers } = await data.getRepository(AgentExchangeEntity).insert({
      stepStatId: stat.id,
      model: 'm',
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
    });
    await seedTexts(data, Number(identifiers[0].id), 'ask', words);
    await door.linkVisit(startId, stat.id);
  };
  const rows = () => app.get(VisitStartRepository).forRun(run.id);
  return { app, run, runs, door, launched, events, refusals, request, start, store, rows };
}

describe('AgentDoor', () => {
  it('refuses write tools to a start that is no step visit, with its reason, and launches nothing', async () => {
    const { app, door, launched, refusals, request, start, rows } = await setup();
    try {
      const refused = await door.outside(start('machine'), request('write')).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as StartRefused).kind).toBe('write');
      expect((refused as StartRefused).message).toBe(WRITE_REFUSAL);
      expect(refusals).toEqual([WRITE_REFUSAL]);
      expect(launched).toEqual([]);
      expect(await rows()).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('lets implement start with write tools in its visit and records the start', async () => {
    const { app, door, launched, request, rows } = await setup();
    try {
      const opened = { attemptId: 'attempt-1' } as OpenedStep;

      await door.inVisit({ opened, step: 'implement', options: { startBy: 'machine' } }, request('write'));

      expect(launched.map((sent) => sent.tools)).toEqual(['write']);
      expect(await rows()).toMatchObject([{ step: 'implement', attemptId: 'attempt-1', outside: false }]);
    } finally {
      await app.close();
    }
  });

  it('refuses an outside start on the input of a finished linked visit, one level above the planner, and keeps the refusal', async () => {
    const { app, door, launched, refusals, request, start, store, rows } = await setup();
    try {
      let startId = '';
      await door.outside({ ...start('machine'), admitted: (id) => void (startId = id) }, request());
      await store(startId, 'Which retry policy?');

      const refused = await door.outside(start('machine'), request()).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(StartRefused);
      const error = refused as StartRefused;
      expect(error.kind).toBe('same-input');
      expect(refusals).toEqual([error.message]);
      expect(error.reasonCode).toBe(REASON.sameInput);
      expect(error.startLevel).toBe(1);
      expect(error.message).toBe('Not started again: same input as visit 1; asked the person who started the run');
      expect(error.question?.text).toContain('Which retry policy?');
      expect(refusedRoute(error)).toEqual({ to: 'wait', code: REASON.sameInput, reason: error.message });
      expect(door.takeRefusal('proj-1')).toMatchObject({ startLevel: 1, question: { from: 'plan' } });
      expect(door.takeRefusal('proj-1')).toBeNull();
      expect(launched).toHaveLength(1);
      expect(await rows()).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('refuses an outside start after a visit whose answer stayed invalid, with its errors in the question', async () => {
    const { app, door, launched, request, start, store } = await setup();
    try {
      let startId = '';
      await door.outside({ ...start('machine'), admitted: (id) => void (startId = id) }, request());
      await store(startId, 'last words', 'failed', ['keep line names unknown task']);

      const refused = await door.outside(start('machine'), request()).catch((error: unknown) => error);

      expect((refused as StartRefused).kind).toBe('same-input');
      expect((refused as StartRefused).question?.text).toContain(
        'The answer was refused for:\n- keep line names unknown task',
      );
      expect(launched).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('puts only the errors of the last linked visit in the question, on a run that holds other documents', async () => {
    const { app, run, door, launched, request, start, store } = await setup();
    try {
      await holdOtherDocuments(app, run);
      let startId = '';
      await door.outside({ ...start('machine'), admitted: (id) => void (startId = id) }, request());
      await store(startId, 'last words', 'failed', ['last visit error']);

      const refused = await door.outside(start('machine'), request()).catch((error: unknown) => error);

      expect((refused as StartRefused).kind).toBe('same-input');
      const text = (refused as StartRefused).question?.text ?? '';
      expect(text).toContain('The answer was refused for:\n- last visit error');
      expect(text).not.toMatch(/implement error|earlier plan error/);
      expect(launched).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("goes on with a person's outside start on the same input", async () => {
    const { app, door, launched, request, start, store } = await setup();
    try {
      let startId = '';
      await door.outside({ ...start('machine'), admitted: (id) => void (startId = id) }, request());
      await store(startId, 'words');

      await door.outside(start('person'), request());

      expect(launched).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  describe('a hop on the input of its last finished visit, while the run waits for the host', () => {
    /**
     * A run whose last plan visit (done unless `visit` says otherwise) was on the input the next hop starts on; the
     * run then waits as given, with no stored reason for `null`. `others` first fills the run with other documents.
     */
    async function hopAfterVisit(
      refusedStart: boolean | null,
      visit: { status?: string; errors?: string[]; others?: boolean } = {},
    ) {
      const ctx = await setup();
      const { app, run, runs } = ctx;
      await mkdir(join(root(app.get(AppConfig)), 'worktrees', run.key), { recursive: true });
      if (visit.others) await holdOtherDocuments(app, run);
      const options = { startBy: 'machine' } as const;
      const first = await ctx.door.admitStep(run.key, 'plan', options, true);
      if (first.kind !== 'admitted') throw new Error('the first hop was not admitted');
      const now = new Date().toISOString();
      const stat = await saveVisit(app, run, {
        step: 'plan',
        attemptId: 'attempt-1',
        status: visit.status ?? 'done',
        errors: visit.errors,
      });
      await app.get(VisitStartRepository).note({
        runId: run.id,
        step: 'plan',
        attemptId: 'attempt-1',
        startedBy: 'machine',
        level: null,
        inputDigest: first.start.digest,
        startReason: null,
        rerunUnfinished: false,
        statId: stat.id,
        createdAt: now,
      });
      if (refusedStart !== null) {
        writeRunState(run, {
          status: 'waiting',
          currentStep: 'plan',
          reason: {
            code: ERROR_CODES.HOST_UNAVAILABLE,
            message: 'down',
            retryAt: '2026-11-26T12:00:00.000Z',
            ...(refusedStart ? { refusedStart: true as const } : {}),
          },
        });
        await storeRun(runs, run);
      }
      return { ...ctx, again: () => ctx.door.admitStep(run.key, 'plan', options, true) };
    }

    it('refuses the hop again when the host wait carries a refused start', async () => {
      const { app, again } = await hopAfterVisit(true);
      try {
        expect(await again()).toMatchObject({ kind: 'refused' });
      } finally {
        await app.close();
      }
    });

    it('runs the unfinished visit again when the host wait carries no refused start', async () => {
      const { app, again } = await hopAfterVisit(false);
      try {
        expect(await again()).toMatchObject({ kind: 'admitted', start: { rerunUnfinished: true } });
      } finally {
        await app.close();
      }
    });

    it('runs a failed visit with no errors of its own again, though other visits of the run have answer errors', async () => {
      const { app, again } = await hopAfterVisit(null, { status: 'failed', others: true });
      try {
        expect(await again()).toMatchObject({ kind: 'admitted', start: { rerunUnfinished: true } });
      } finally {
        await app.close();
      }
    });

    it('refuses a visit whose answer stayed invalid, with its errors only in the question', async () => {
      const { app, again } = await hopAfterVisit(null, {
        status: 'failed',
        errors: ['last visit error'],
        others: true,
      });
      try {
        const refused = await again();

        expect(refused).toMatchObject({ kind: 'refused', question: { from: 'plan' } });
        const text = refused.kind === 'refused' ? (refused.question?.text ?? '') : '';
        expect(text).toContain('The answer was refused for:\n- last visit error');
        expect(text).not.toMatch(/implement error|earlier plan error/);
      } finally {
        await app.close();
      }
    });
  });

  describe("a machine's hop on the same review input, once the person answered the run's questions", () => {
    /**
     * A code review whose last visit was on the input the next hop starts on, with the questions of its review and the
     * person's answer to them. The answer came after the visit, or the visit started after the answer.
     */
    async function reviewAfterAnswer(answeredAfterVisit: boolean) {
      const ctx = await setup();
      const { app, run, runs, door } = ctx;
      await mkdir(join(root(app.get(AppConfig)), 'worktrees', run.key), { recursive: true });
      writeRunState(run, { status: 'waiting', currentStep: 'code-review' });
      await storeRun(runs, run);
      const options = { startBy: 'machine' } as const;
      const first = await door.admitStep(run.key, 'code-review', options, true);
      if (first.kind !== 'admitted') throw new Error('the first hop was not admitted');
      const stat = await saveVisit(app, run, { step: 'code-review', attemptId: 'attempt-1', status: 'done' });
      const hour = 60 * 60_000;
      await app.get(VisitStartRepository).note({
        runId: run.id,
        step: 'code-review',
        attemptId: 'attempt-1',
        startedBy: 'machine',
        level: null,
        inputDigest: first.start.digest,
        startReason: null,
        rerunUnfinished: false,
        statId: stat.id,
        createdAt: new Date(Date.now() + (answeredAfterVisit ? -hour : hour)).toISOString(),
      });
      const documents = app.get(DocumentRepository);
      await documents.putDocument(
        (await runs.findRun(run.key))!,
        ARTIFACTS.reviewQuestions.kind,
        renderQuestions(['Which cache do you want?']),
      );
      await documents.putDocument(
        (await runs.findRun(run.key))!,
        ARTIFACTS.answers.kind,
        renderAnswers([['Which cache do you want?', 'Redis']]),
      );
      return { ...ctx, again: () => door.admitStep(run.key, 'code-review', options, true) };
    }

    it('admits the same review input when the answer came after the visit, since the step has not read it', async () => {
      const { app, again } = await reviewAfterAnswer(true);
      try {
        expect(await again()).toMatchObject({ kind: 'admitted' });
      } finally {
        await app.close();
      }
    });

    it('refuses the same review input when the visit started after the answer, since it has read the answer', async () => {
      const { app, again } = await reviewAfterAnswer(false);
      try {
        expect(await again()).toMatchObject({ kind: 'refused' });
      } finally {
        await app.close();
      }
    });
  });

  describe("a machine's start of a part that waits for its planner, on the input of its last visit", () => {
    /**
     * A part of an epic whose implement visit had the input the next start runs on, and that waits for its planner. The
     * part's own chat holds a pending entry of the given kind, or none.
     */
    async function partAfterVisit(kind: 'question' | 'escalation' | null) {
      const ctx = await setup();
      const { app, run, runs } = ctx;
      await mkdir(join(root(app.get(AppConfig)), 'worktrees', run.key), { recursive: true });
      run.parentRunId = (await save(runs, 'epic-1', 'implement', 'waiting')).id;
      await storeRun(runs, run);
      const options = { startBy: 'machine' } as const;
      const first = await ctx.door.admitStep(run.key, 'implement', options, true);
      if (first.kind !== 'admitted') throw new Error('the first start was not admitted');
      const stat = await saveVisit(app, run, { step: 'implement', attemptId: 'attempt-1', status: 'done' });
      await app.get(VisitStartRepository).note({
        runId: run.id,
        step: 'implement',
        attemptId: 'attempt-1',
        startedBy: 'machine',
        level: null,
        inputDigest: first.start.digest,
        startReason: null,
        rerunUnfinished: false,
        statId: stat.id,
        createdAt: new Date().toISOString(),
      });
      writeRunState(run, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.asksPlanner, message: 'waits for the planner' },
      });
      await storeRun(runs, run);
      if (kind) {
        await app.get(PlanChatStore).appendEntry(run.key, {
          key: `${kind}-1`,
          role: 'planner',
          kind,
          from: 'implement',
          text: 'Which retry policy?',
          at: new Date().toISOString(),
          state: 'pending',
        });
      }
      return { ...ctx, again: () => ctx.door.admitStep(run.key, 'implement', options, true) };
    }

    it('admits the start while its own chat holds a question, so its planner takes the question first', async () => {
      const { app, again } = await partAfterVisit('question');
      try {
        expect(await again()).toMatchObject({ kind: 'admitted', start: { rerunUnfinished: true } });
      } finally {
        await app.close();
      }
    });

    it('admits the start while its own chat holds an escalation its planner passed on', async () => {
      const { app, again } = await partAfterVisit('escalation');
      try {
        expect(await again()).toMatchObject({ kind: 'admitted', start: { rerunUnfinished: true } });
      } finally {
        await app.close();
      }
    });

    it("refuses the start on the same input while its own chat holds neither, as a part waiting for the epic's planner", async () => {
      const { app, again } = await partAfterVisit(null);
      try {
        expect(await again()).toMatchObject({ kind: 'refused' });
      } finally {
        await app.close();
      }
    });

    it('blocks a part a person stopped, though its own chat holds a question', async () => {
      const { app, run, runs, again } = await partAfterVisit('question');
      try {
        writeRunState(run, { status: 'stopped', reason: { code: REASON.stopped, message: STOP_NOTE } });
        await storeRun(runs, run);

        expect(await again()).toMatchObject({ kind: 'blocked' });
      } finally {
        await app.close();
      }
    });
  });

  it('reads a run a person stopped as stopped, and a run that waits on a person as not', async () => {
    const { app, run, runs, door } = await setup();
    try {
      writeRunState(run, { status: 'stopped', reason: { code: REASON.stopped, message: STOP_NOTE } });
      await storeRun(runs, run);
      expect(await door.stopped(run)).toBe(true);

      writeRunState(run, { status: 'waiting', reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'over' } });
      await storeRun(runs, run);
      expect(await door.stopped(run)).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('refuses an outside start when the limit is reached on the launch run while a step holds the run', async () => {
    const { app, run, runs, door, launched, refusals, request, start } = await setup({ MAX_RUN_USD: '25' });
    try {
      writeRunState(run, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, run);
      await seedCall(app.get(AgentCallRepository), { runKey: run.key, step: 'implement', usd: 30 });

      const refused = await door.outside(start('machine'), request('read')).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as StartRefused).kind).toBe('limit');
      expect(refusals).toEqual([(refused as StartRefused).message]);
      expect((refused as StartRefused).reasonCode).toBe(ERROR_CODES.SPEND_LIMIT);
      expect(refusedRoute(refused as StartRefused)).toMatchObject({ to: 'wait', code: ERROR_CODES.SPEND_LIMIT });
      expect(launched).toEqual([]);
      expect(await app.get(DocumentRepository).latestBody(run.key, 'spend')).toContain('over the spend limit');
    } finally {
      await app.close();
    }
  });

  it("lets a person's outside start and a start of an admitted round launch over the limit, and refuses the others", async () => {
    const { app, run, runs, door, launched, request, start } = await setup({ MAX_RUN_USD: '25' });
    try {
      writeRunState(run, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, run);
      await seedCall(app.get(AgentCallRepository), { runKey: run.key, step: 'implement', usd: 30 });

      await door.outside(start('person'), request('read'));
      await door.outside({ ...start('machine'), round: true }, request('read'));
      expect(launched).toHaveLength(2);

      const refused = await door.outside(start('planner'), request('read')).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as StartRefused).message).toContain('MAX_RUN_USD $25.00');
      expect(launched).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('asks the spend limit once for a round, and a person goes past it', async () => {
    const { app, run, runs, door } = await setup({ MAX_RUN_USD: '25' });
    try {
      writeRunState(run, { status: 'running', currentStep: 'code-review' });
      await storeRun(runs, run);
      await door.admitRound(run, 'code-review', 'machine');
      await seedCall(app.get(AgentCallRepository), { runKey: run.key, step: 'code-review', usd: 30 });

      await door.admitRound(run, 'code-review', 'person');
      const refused = await door.admitRound(run, 'code-review', 'machine').catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as StartRefused).kind).toBe('limit');
      expect(await app.get(DocumentRepository).latestBody(run.key, 'spend')).toContain('MAX_RUN_USD $25.00');
    } finally {
      await app.close();
    }
  });

  it("blocks a hop of the machine over the limit with SPEND_LIMIT and its words, and admits a person's", async () => {
    const { app, run, door } = await setup({ MAX_RUN_USD: '25' });
    try {
      await seedCall(app.get(AgentCallRepository), { runKey: run.key, step: 'implement', usd: 30 });

      expect((await door.admitStep(run.key, 'implement', {}, false)).kind).toBe('admitted');
      expect((await door.admitStep(run.key, 'implement', { startBy: 'machine' }, false)).kind).toBe('blocked');

      const stored = (await app.get(RunRepository).findRun(run.key))!;
      expect(storedState(stored).reason).toMatchObject({
        code: ERROR_CODES.SPEND_LIMIT,
        message:
          'spent $30.00 of MAX_RUN_USD $25.00. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself',
      });
    } finally {
      await app.close();
    }
  });

  it('refuses any start of a halted run with StepStopped', async () => {
    const { app, door, launched, request, start } = await setup();
    try {
      app.get(RunStop).halt('proj-1');

      await expect(door.outside(start('person'), request())).rejects.toBeInstanceOf(StepStopped);
      await expect(
        door.inVisit({ opened: { attemptId: 'attempt-9' } as OpenedStep, step: 'plan', options: {} }, request()),
      ).rejects.toBeInstanceOf(StepStopped);
      expect(launched).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('gives admitted the start id, which names the stored row, before the launch', async () => {
    const { app, door, events, request, start, rows } = await setup();
    try {
      let startId = '';
      await door.outside(
        {
          ...start('machine'),
          admitted: (id) => {
            startId = id;
            events.push('admitted');
          },
        },
        request(),
      );

      expect(events).toEqual(['admitted', 'launch']);
      expect(await rows()).toMatchObject([{ attemptId: startId, outside: true, step: 'plan' }]);
    } finally {
      await app.close();
    }
  });
});

describe('AgentDoor.turn', () => {
  const brief = { backlogId: 1, turnKey: 'turn-a', brief: 'plan the backlog' };
  const turnRequest = (tools: AgentLaunchRequest['tools'] = 'plan'): AgentLaunchRequest =>
    ({
      key: 'turn-a',
      step: 'backlog-plan',
      tools,
      run: { id: 7, spentUsd: 0, agentCalls: 0, activeAttempt: null },
    }) as never;

  it("refuses a machine's turn over the spend limit of its own spend, with the words, and launches nothing", async () => {
    const { app, door, launched, refusals } = await setup({ MAX_RUN_USD: '25' });
    try {
      await seedTurnCall(app.get(AgentCallRepository), { turnKey: 'turn-a', usd: 30 });

      const refused = await door.turn({ ...brief, by: 'machine' }, turnRequest()).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as StartRefused).kind).toBe('limit');
      expect((refused as StartRefused).message).toContain('spent $30.00 of MAX_RUN_USD $25.00');
      expect(refusals).toEqual([(refused as StartRefused).message]);
      expect(launched).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("launches a person's turn over the limit, and a machine's turn whose own spend is under it", async () => {
    const { app, door, launched } = await setup({ MAX_RUN_USD: '25' });
    try {
      await seedTurnCall(app.get(AgentCallRepository), { turnKey: 'turn-a', usd: 30 });
      await seedTurnCall(app.get(AgentCallRepository), { turnKey: 'turn-b', usd: 1 });

      await door.turn({ ...brief, by: 'person' }, turnRequest());
      await door.turn({ ...brief, turnKey: 'turn-b', by: 'machine' }, { ...turnRequest(), key: 'turn-b' });

      expect(launched.map((sent) => sent.key)).toEqual(['turn-a', 'turn-b']);
    } finally {
      await app.close();
    }
  });

  it('refuses write tools to a turn, with their reason, and launches nothing', async () => {
    const { app, door, launched, refusals } = await setup();
    try {
      const refused = await door
        .turn({ ...brief, by: 'person' }, turnRequest('write'))
        .catch((error: unknown) => error);

      expect((refused as StartRefused).kind).toBe('write');
      expect(refusals).toEqual([WRITE_REFUSAL]);
      expect(launched).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
