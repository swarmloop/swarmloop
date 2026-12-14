import 'reflect-metadata';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { StepEvent } from '../../contract/steps/step-events';
import { AppConfig } from '../../config/env/env';
import { agentFor } from '../../config/agents/agents';
import { attemptOutputPath } from '../../core/output/attempt-output';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { storedState, writeRunState } from '../../history/run-state';
import { RunStop } from '../../agent/run/stop';
import { CommandRepository } from '../../history/commands/command.repository';
import { interruptionSentence, readInterruption } from '../../contract/states/interruption';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { DataSource } from 'typeorm';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunQueriesService } from '../../api/run-queries/run-queries.service';
import { LiveHub } from '../../live/live.hub';
import { recordRunWrites } from '../../testing/run-writes.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { save } from '../../testing/runs.spec-helpers';
import { CommandService } from '../commands/command.service';
import { DiskGuard } from '../housekeeping/disk-guard';
import { Reconciler } from './reconciler';
import { PipelineService } from '../pipeline.service';

const GB = 1024 ** 3;
const MACHINE = { by: 'machine', level: null };

type AcceptedCall = [command: string, key: string, args: unknown, options: unknown];

/** What a test changes of the shared sandbox fake; the shared fake answers from it. */
interface SandboxOverrides {
  attemptRunning?: () => Promise<boolean | null>;
  dockerAnswers?: () => Promise<boolean>;
}

/** One streamed request of the model the seeded rows name, as the CLI writes it. */
function assistantLine(id: string, usage: { input: number; output: number }): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      id,
      model: 'claude-opus-5-5',
      usage: { input_tokens: usage.input, output_tokens: usage.output },
    },
  });
}

/** A stored price table for the runtime that runs the implement step. */
async function cachePrices(world: TestApp): Promise<void> {
  const agent = agentFor(world.app.get(AppConfig).env, null, 'implement');
  const row = {
    inputPerMillion: 10,
    outputPerMillion: 20,
    cacheReadPerMillion: 1,
    cacheWritePerMillion: 5,
    cacheWrite5mPerMillion: null,
    cacheWrite1hPerMillion: null,
  };
  const prices = JSON.stringify({ 'claude-opus-5-5': row });
  await world.app.get(RuntimeModelsRepository).saveTry(agent.runtime, { prices, failure: null }, world.clock.iso());
}

describe('reconciler waits and automatic tries', () => {
  let shared: TestApp;
  let overrides: SandboxOverrides = {};
  let accepted: AcceptedCall[] = [];
  let timerApp: TestApp | null = null;
  let counter = 0;
  let KEY = '';
  const holds: (() => void)[] = [];
  const envBefore: { MIN_FREE_GB?: number; MAX_LAUNCHES?: number } = {};

  beforeAll(async () => {
    shared = await createTestApp({
      sandbox: {
        attemptRunning: () => overrides.attemptRunning?.() ?? Promise.resolve(false),
        dockerAnswers: () => overrides.dockerAnswers?.() ?? Promise.reject(new Error('no docker answer set')),
      },
    });
    envBefore.MIN_FREE_GB = shared.app.get(AppConfig).env.MIN_FREE_GB;
    envBefore.MAX_LAUNCHES = shared.app.get(AppConfig).env.MAX_LAUNCHES;
  });

  afterAll(async () => {
    await shared.close();
  });

  beforeEach(() => {
    KEY = `PROJ-7${++counter}`;
    overrides = {};
    accepted = [];
    jest.spyOn(shared.app.get(CommandService), 'accept').mockImplementation((...call) => {
      accepted.push(call as unknown as AcceptedCall);
      return Promise.resolve({} as never);
    });
    // A relaunch is stored with the visit and held here: the resume handler does nothing, so no step starts.
    shared.app.get(CommandService).register('resume', () => Promise.resolve(undefined));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    holds.splice(0).forEach((release) => release());
    await timerApp?.close();
    timerApp = null;
    const env = shared.app.get(AppConfig).env;
    env.MIN_FREE_GB = envBefore.MIN_FREE_GB as number;
    env.MAX_LAUNCHES = envBefore.MAX_LAUNCHES as number;
    // What the test left behind must not reach the next one: a stored command that never ran, a run that is not done.
    const commands = shared.app.get(CommandRepository);
    await shared.app.get(CommandService).idle();
    for (const command of [...(await commands.listAccepted()), ...(await commands.listExecuting())]) {
      await commands.finish(command.id, 'failed', { error: { message: 'the test ended' } });
    }
    const runs = shared.app.get(RunRepository);
    for (const run of await runs.listRuns()) {
      if (run.status === 'done') continue;
      writeRunState(run, { status: 'done', activeAttempt: null, reason: null });
      await storeRun(runs, run);
    }
  });

  async function boot(sandbox: SandboxOverrides = {}): Promise<TestApp> {
    overrides = sandbox;
    return shared;
  }

  async function park(world: TestApp, status: string, code: string, extra: { retryAt?: string } = {}) {
    const runs = world.app.get(RunRepository);
    const run = await save(runs, KEY, 'implement', status);
    writeRunState(run, { status, activeAttempt: null, reason: { code, message: 'reason', ...extra } });
    return storeRun(runs, run);
  }

  const reasonOf = async (world: TestApp) => storedState((await world.app.get(RunRepository).findRun(KEY))!).reason;

  describe('resumeHostUnavailable', () => {
    it('resumes once the next try has passed and not before', async () => {
      const world = await boot();
      const retryAt = new Date(world.clock.now() + 300_000).toISOString();
      await park(world, 'waiting', ERROR_CODES.HOST_UNAVAILABLE, { retryAt });

      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([]);

      world.clock.advance(300_000);
      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([['resume', KEY, MACHINE, { idempotencyKey: `host-none-${retryAt}` }]]);
    });

    it('never resumes a stopped run', async () => {
      const world = await boot();
      await park(world, 'stopped', 'STOPPED');
      world.clock.advance(600_000);

      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([]);
    });
  });

  describe('Stop on an outage wait', () => {
    it.each([ERROR_CODES.HOST_UNAVAILABLE, ERROR_CODES.DOCKER_UNAVAILABLE])(
      'leaves a run waiting on %s stopped, and no automatic try starts it',
      async (code) => {
        const world = await boot({ dockerAnswers: jest.fn().mockResolvedValue(true) });
        await park(world, 'waiting', code, { retryAt: new Date(world.clock.now()).toISOString() });

        await expect(world.app.get(PipelineService).stop(KEY)).resolves.toMatchObject({ exitCode: 0 });
        world.clock.advance(600_000);
        await world.app.get(Reconciler).resumeWaits();
        await world.app.get(Reconciler).resumeWaits();

        expect(accepted).toEqual([]);
        expect(await reasonOf(world)).toMatchObject({ code: 'STOPPED' });
        expect(await world.app.get(RunRepository).findRun(KEY)).toMatchObject({ status: 'stopped' });
      },
    );
  });

  describe('docker that does not answer', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** A reconcile pass that probes a silent docker three times, with the settler's backoff between the probes. */
    async function reconcileThroughBackoff(world: TestApp, run: Awaited<ReturnType<RunRepository['begin']>>) {
      let settled = false;
      const pass = world.app
        .get(Reconciler)
        .reconcile(run)
        .finally(() => {
          settled = true;
        });
      // The settler reads the attempt's output from the disk before it probes, so its backoff timers start later.
      while (!settled) {
        await jest.advanceTimersByTimeAsync(1_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      await pass;
    }
    it('waits with DOCKER_UNAVAILABLE, keeps the attempt and starts nothing', async () => {
      const attemptRunning = jest.fn().mockResolvedValue(null);
      const world = await boot({ attemptRunning });
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');

      await reconcileThroughBackoff(world, run);

      const stored = await world.app.get(RunRepository).findRun(KEY);
      expect(stored).toMatchObject({ status: 'waiting', activeAttempt: run.activeAttempt });
      expect(await reasonOf(world)).toMatchObject({ code: ERROR_CODES.DOCKER_UNAVAILABLE });
      expect(await world.app.get(VisitRepository).listStats(stored!.id)).toHaveLength(0);
    });

    it('probes every tick, moves the next try forward and starts nothing while silent', async () => {
      const probes: string[] = [];
      const attemptRunning = async () => {
        probes.push(KEY);
        return null;
      };
      const world = await boot({ attemptRunning });
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      await reconcileThroughBackoff(world, run);
      const first = (await reasonOf(world))!.retryAt!;
      const probed = probes.length;

      world.clock.advance(60_000);
      await world.app.get(Reconciler).resumeWaits();

      expect(probes).toHaveLength(probed + 1);
      expect(Date.parse((await reasonOf(world))!.retryAt!)).toBeGreaterThan(Date.parse(first));
      expect(await world.app.get(RunRepository).findRun(KEY)).toMatchObject({ status: 'waiting' });
      expect(accepted).toEqual([]);
    });

    it('settles the run as today once docker answers and the container is gone', async () => {
      const attemptRunning = jest.fn().mockResolvedValue(null);
      const world = await boot({ attemptRunning });
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      await reconcileThroughBackoff(world, run);
      attemptRunning.mockResolvedValue(false);

      await world.app.get(Reconciler).resumeWaits();

      const stored = (await world.app.get(RunRepository).findRun(KEY))!;
      expect(stored.status).toBe('waiting');
      const [visit] = await world.app.get(VisitRepository).listStats(stored.id);
      expect(visit).toMatchObject({ status: 'failed', killReason: 'process died' });
    });

    it('waits for a container that still runs once docker answers', async () => {
      const attemptRunning = jest.fn().mockResolvedValue(null);
      const world = await boot({ attemptRunning });
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      await reconcileThroughBackoff(world, run);
      attemptRunning.mockResolvedValue(true);

      await world.app.get(Reconciler).resumeWaits();

      expect(await world.app.get(RunRepository).findRun(KEY)).toMatchObject({ status: 'running', state: 'working' });
    });

    it('resumes a run with no attempt once docker answers', async () => {
      const dockerAnswers = jest.fn().mockResolvedValue(false);
      const world = await boot({ dockerAnswers });
      await park(world, 'waiting', ERROR_CODES.DOCKER_UNAVAILABLE);

      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([]);

      dockerAnswers.mockResolvedValue(true);
      const waiting = await world.app.get(RunRepository).findRun(KEY);
      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([
        ['resume', KEY, MACHINE, { idempotencyKey: `docker-none-${storedState(waiting!).reason?.retryAt}` }],
      ]);
    });

    it('never resumes a stopped run', async () => {
      const world = await boot({ dockerAnswers: jest.fn().mockResolvedValue(true) });
      await park(world, 'stopped', 'STOPPED');

      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([]);
    });
  });

  describe('Stop on a usage-limit wait', () => {
    it('never resumes a stopped run', async () => {
      const world = await boot();
      await park(world, 'waiting', ERROR_CODES.RUNTIME_LIMIT);

      await expect(world.app.get(PipelineService).stop(KEY)).resolves.toMatchObject({ exitCode: 0 });
      world.clock.advance(600_000);
      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([]);
      expect(await reasonOf(world)).toMatchObject({ code: 'STOPPED' });
      expect(await world.app.get(RunRepository).findRun(KEY)).toMatchObject({ status: 'stopped' });
    });
  });

  describe('resumeDiskLow', () => {
    it('resumes once the free space is above MIN_FREE_GB and not before', async () => {
      const world = await boot();
      world.app.get(AppConfig).env.MIN_FREE_GB = 10;
      const guard = world.app.get(DiskGuard);
      await park(world, 'waiting', ERROR_CODES.DISK_LOW);

      guard.useFreeBytes(async () => 5 * GB);
      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([]);

      guard.useFreeBytes(async () => 20 * GB);
      await world.app.get(Reconciler).resumeWaits();
      expect(accepted).toEqual([['resume', KEY, MACHINE, { idempotencyKey: 'disk-none-reason' }]]);
    });

    it('never resumes a stopped run', async () => {
      const world = await boot();
      world.app.get(DiskGuard).useFreeBytes(async () => 500 * GB);
      await park(world, 'stopped', 'STOPPED');

      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([]);
    });
  });

  describe('resumeWaits', () => {
    const question = {
      key: 'ask-implement-1',
      role: 'planner' as const,
      kind: 'question' as const,
      from: 'implement',
      text: 'Which page size?',
      at: '2026-01-01T00:00:00.000Z',
      state: 'pending' as const,
    };

    it('resumes a run whose step still waits for the planner, once for each question', async () => {
      const world = await boot();
      await park(world, 'waiting', REASON.asksPlanner);
      await world.app.get(PlanChatStore).appendEntry(KEY, question);

      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([['resume', KEY, MACHINE, { idempotencyKey: 'planner-ask-implement-1' }]]);
    });

    it('leaves a run alone whose question the planner answered', async () => {
      const world = await boot();
      await park(world, 'waiting', REASON.asksPlanner);
      const chat = world.app.get(PlanChatStore);
      await chat.appendEntry(KEY, question);
      await chat.markTaken(KEY, [question.key]);

      await world.app.get(Reconciler).resumeWaits();

      expect(accepted).toEqual([]);
    });
  });

  describe('a step cut by a restart', () => {
    /** A run `running` with a dead owner and an attempt: `reconcile` stores its `process died` visit. */
    async function cut(world: TestApp) {
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      await world.app.get(Reconciler).reconcile(begun);
      return { run: (await world.app.get(RunRepository).findRun(KEY))!, attempt: begun.activeAttempt };
    }

    /** The relaunch commands stored for the run, once the executor has taken what it was given. */
    async function relaunches(world: TestApp, runId: number) {
      await world.app.get(CommandService).idle();
      return (await world.app.get(CommandRepository).listForRun(runId)).filter((command) =>
        command.idempotencyKey?.startsWith('relaunch-'),
      );
    }

    it('is relaunched once while failed launches are below MAX_LAUNCHES', async () => {
      const world = await boot();
      const { run, attempt } = await cut(world);

      expect(run.status).toBe('waiting');
      expect((await relaunches(world, run.id)).map((command) => [command.type, command.idempotencyKey])).toEqual([
        ['resume', `relaunch-${attempt}`],
      ]);
      await world.app.get(Reconciler).reconcileRuns();
      expect(await relaunches(world, run.id)).toHaveLength(1);
    });

    it('records every saved state between the cut attempt and the relaunch, none failed', async () => {
      const world = await boot();
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      const writes = recordRunWrites(world.app.get(DataSource));
      try {
        await world.app.get(Reconciler).reconcile(begun);
      } finally {
        writes.stop();
      }

      const run = (await world.app.get(RunRepository).findRun(KEY))!;
      expect(writes.statuses.at(-1)).toBe('waiting');
      expect(writes.statuses).not.toContain('failed');
      const [command] = await relaunches(world, run.id);
      expect(command).toMatchObject({ type: 'resume', idempotencyKey: `relaunch-${begun.activeAttempt}` });
    });

    it('stores the interruption note with the decision in the visit', async () => {
      const world = await boot();
      const runs = world.app.get(RunRepository);
      const lastVisit = async () => {
        const run = (await runs.findRun(KEY))!;
        const visit = (await world.app.get(VisitRepository).listStats(run.id)).at(-1)!;
        const notes = (await world.app.get(DocumentRepository).listDocuments(run.id)).filter(
          (document) => document.kind === 'interruption' && document.stepStatId === visit.id,
        );
        return { run, visit, note: notes.length ? readInterruption(notes[0].body) : null };
      };

      await cut(world);
      let seen = await lastVisit();
      expect(seen.note).toEqual({ at: seen.visit.finishedAt, relaunched: true });

      await cut(world);
      await cut(world);
      seen = await lastVisit();
      expect(seen.run.status).toBe('failed');
      expect(seen.note).toEqual({ at: seen.visit.finishedAt, relaunched: false, cause: 'limit', limit: 3 });
    });

    it('stores a stop note when a Stop is pending, and none for a visit with no dead attempt', async () => {
      const world = await boot();
      const runs = world.app.get(RunRepository);
      const run = await runs.begin(KEY, 'implement');
      await world.app.get(CommandRepository).accept({ type: 'stop', key: KEY, payload: {}, admit: () => undefined });
      await world.app.get(Reconciler).reconcile(run);

      const stopped = (await runs.findRun(KEY))!;
      const visit = (await world.app.get(VisitRepository).listStats(stopped.id)).at(-1)!;
      const stored = await world.app.get(DocumentRepository).listDocuments(stopped.id);
      const note = stored.find((document) => document.kind === 'interruption' && document.stepStatId === visit.id);
      expect(readInterruption(note!.body)).toEqual({ at: visit.finishedAt, relaunched: false, cause: 'stop' });

      const other = await save(runs, 'PROJ-701', 'implement', 'running');
      writeRunState(other, { status: 'running', activeAttempt: null });
      await storeRun(runs, other);
      await world.app.get(Reconciler).reconcile(other);
      const bare = (await runs.findRun('PROJ-701'))!;
      const documents = await world.app.get(DocumentRepository).listDocuments(bare.id);
      expect(documents.some((document) => document.kind === 'error')).toBe(true);
      expect(documents.some((document) => document.kind === 'interruption')).toBe(false);
    });

    it('charges a visit that died with the streamed cost and tokens of its attempt, and 0 with no rows', async () => {
      const world = await boot();
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      const calls = world.app.get(AgentCallRepository);
      const attemptId = begun.activeAttempt!;
      await seedCall(calls, { runKey: KEY, attemptId, usd: 0.5, input: 10, cacheRead: 100, cacheWrite: 20, output: 5 });
      await seedPingCall(world.app.get(DataSource), calls, { runKey: KEY, attemptId, usd: 0.25, output: 4 });
      await seedCall(calls, { runKey: KEY, attemptId: 'other-attempt', usd: 9, output: 999 });
      await seedCall(calls, { runKey: KEY, attemptId, usd: 8, output: 888, statId: 4242 });

      // The copy the settler stores the visit with carries the run row's spend, which holds the charge once.
      const visits = world.app.get(VisitRepository);
      const finalize = visits.finalize.bind(visits);
      const spentOnCopy: number[] = [];
      jest.spyOn(visits, 'finalize').mockImplementation((attempt, copy, ...rest) => {
        spentOnCopy.push(copy.spentUsd);
        return finalize(attempt, copy, ...rest);
      });

      await world.app.get(Reconciler).reconcile(begun);

      expect(spentOnCopy).toEqual([17.75]);

      const run = (await world.app.get(RunRepository).findRun(KEY))!;
      const [visit] = await world.app.get(VisitRepository).listStats(run.id);
      expect(visit).toMatchObject({
        status: 'failed',
        killReason: 'process died',
        usd: 0.5,
        tokensIn: 130,
        tokensOut: 5,
      });
      // The run keeps the sum of every call row with its key, written as each request arrived.
      expect(run.spentUsd).toBe(17.75);

      const empty = await world.app.get(RunRepository).begin('PROJ-799', 'implement');
      await world.app.get(Reconciler).reconcile(empty);
      const stored = (await world.app.get(RunRepository).findRun('PROJ-799'))!;
      expect((await world.app.get(VisitRepository).listStats(stored.id))[0]).toMatchObject({
        usd: 0,
        tokensIn: 0,
        tokensOut: 0,
      });
    });

    it('charges the requests its output file holds beyond the rows, and gives an attempt with no row a row of its own', async () => {
      const world = await boot();
      const messages = [
        assistantLine('m1', { input: 1000, output: 100 }),
        assistantLine('m2', { input: 2000, output: 50 }),
      ];
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      const attemptId = begun.activeAttempt!;
      await cachePrices(world);
      await writeFile(attemptOutputPath(world.root, KEY, 'implement', attemptId), messages.join('\n'));
      // The first request was read as it streamed; the second came after the restart.
      await seedCall(world.app.get(AgentCallRepository), {
        runKey: KEY,
        attemptId,
        usd: 0.012,
        input: 1000,
        output: 100,
      });

      await world.app.get(Reconciler).reconcile(begun);

      const run = (await world.app.get(RunRepository).findRun(KEY))!;
      const [visit] = await world.app.get(VisitRepository).listStats(run.id);
      expect(visit).toMatchObject({ killReason: 'process died', tokensIn: 3000, tokensOut: 150 });
      expect(visit.usd).toBeCloseTo(0.033);
      expect(run.spentUsd).toBeCloseTo(0.033);
      expect(await world.app.get(VisitRepository).listExchanges([visit.id])).toHaveLength(1);

      const bare = await world.app.get(RunRepository).begin('PROJ-798', 'implement');
      await cachePrices(world);
      await writeFile(attemptOutputPath(world.root, 'PROJ-798', 'implement', bare.activeAttempt!), messages[0]);
      await world.app.get(Reconciler).reconcile(bare);
      const stored = (await world.app.get(RunRepository).findRun('PROJ-798'))!;
      const [only] = await world.app.get(VisitRepository).listStats(stored.id);
      expect(only).toMatchObject({ tokensIn: 1000, tokensOut: 100 });
      expect(only.usd).toBeCloseTo(0.012);
      expect(await world.app.get(VisitRepository).listExchanges([only.id])).toEqual([
        expect.objectContaining({ endKind: 'failed', errorText: 'process died', ownUsd: expect.closeTo(0.012) }),
      ]);
    });

    it('closes the rows a dead attempt left open and links them, with the rows of other attempts left alone', async () => {
      const world = await boot();
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      const calls = world.app.get(AgentCallRepository);
      const attemptId = begun.activeAttempt!;
      const open = await calls.open({
        kind: 'call',
        startedAt: '2026-11-26T10:00:00.000Z',
        runKey: KEY,
        step: 'implement',
        attemptId,
        resumed: false,
        runtime: 'claude',
        model: 'claude-opus-5-5',
        requestText: 'ask',
      });
      const finished = await seedCall(calls, { runKey: KEY, attemptId, usd: 0.5 });
      const other = await seedCall(calls, { runKey: KEY, attemptId: 'attempt-left-alone', usd: 1 });

      await world.app.get(Reconciler).reconcile(begun);

      const run = (await world.app.get(RunRepository).findRun(KEY))!;
      const [visit] = await world.app.get(VisitRepository).listStats(run.id);
      const linked = await world.app.get(VisitRepository).listExchanges([visit.id]);
      expect(linked.map((row) => row.id)).toEqual([open, finished]);
      expect(linked.map((row) => row.endKind)).toEqual(['failed', 'done']);
      expect(linked[0].errorText).toBe('process died');
      expect(
        (await world.app.get(AgentCallRepository).rowsOfAttempt('attempt-left-alone')).map((row) => row.id),
      ).toEqual([other]);
    });

    it('stays failed at MAX_LAUNCHES', async () => {
      const world = await boot();
      world.app.get(AppConfig).env.MAX_LAUNCHES = 1;

      const { run } = await cut(world);

      expect(run.status).toBe('failed');
      expect(await relaunches(world, run.id)).toHaveLength(0);
    });

    it('is not relaunched when a Stop is pending', async () => {
      const world = await boot();
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      await world.app.get(CommandRepository).accept({ type: 'stop', key: KEY, payload: {}, admit: () => undefined });

      await world.app.get(Reconciler).reconcile(run);

      const stored = (await world.app.get(RunRepository).findRun(KEY))!;
      expect(stored.status).toBe('failed');
      expect(await relaunches(world, stored.id)).toHaveLength(0);
    });

    it('does not relaunch when a Stop arrives while the dead attempt is settled', async () => {
      const world = await boot();
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      const events = world.app.get(StepEventLog);
      const lastOfAttempt = events.lastOfAttempt.bind(events);
      jest.spyOn(events, 'lastOfAttempt').mockImplementation(async (...args) => {
        await world.app.get(CommandRepository).accept({ type: 'stop', key: KEY, payload: {}, admit: () => undefined });
        return lastOfAttempt(...args);
      });

      await world.app.get(Reconciler).reconcile(run);

      const stored = (await world.app.get(RunRepository).findRun(KEY))!;
      expect(stored.status).toBe('failed');
      expect(await relaunches(world, stored.id)).toHaveLength(0);
    });

    it('does not relaunch when a Stop arrives while the dead attempt is charged', async () => {
      const world = await boot();
      const run = await world.app.get(RunRepository).begin(KEY, 'implement');
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let charging: () => void = () => undefined;
      const began = new Promise<void>((resolve) => {
        charging = resolve;
      });
      const calls = world.app.get(AgentCallRepository);
      const spy = jest.spyOn(calls, 'rowsOfAttempt').mockImplementation(async () => {
        charging();
        await gate;
        return [];
      });

      try {
        const settled = world.app.get(Reconciler).reconcile(run);
        await began;
        await world.app.get(CommandRepository).accept({ type: 'stop', key: KEY, payload: {}, admit: () => undefined });
        release();
        await settled;
      } finally {
        spy.mockRestore();
      }

      const stored = (await world.app.get(RunRepository).findRun(KEY))!;
      expect(stored.status).toBe('failed');
      expect(await relaunches(world, stored.id)).toHaveLength(0);
      const visit = (await world.app.get(RunQueriesService).step(KEY, 'implement')).visits.at(-1);
      expect(visit?.interruption).toMatchObject({ relaunched: false, cause: 'stop' });
    });

    it('records the interruption of an attempt that left its final result, so its transcript shows the note', async () => {
      const world = await boot();
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      const attemptId = begun.activeAttempt!;
      await mkdir(join(world.root, 'data'), { recursive: true });
      await writeFile(
        attemptOutputPath(world.root, KEY, 'implement', attemptId),
        '{"type":"result","subtype":"success"}\n',
      );
      // What its step stored before the server died: it started and its agent returned, but it recorded no end.
      const stored = (seq: number, rest: object) =>
        ({
          payloadVersion: 1,
          eventId: `event-${seq}`,
          runId: begun.id,
          attemptId,
          step: 'implement',
          seq,
          occurredAt: world.clock.iso(),
          parentSpanId: null,
          ...rest,
        }) as StepEvent;
      const log = world.app.get(StepEventLog);
      await log.append([
        stored(1, { kind: 'attempt.started', stepKind: 'agent', agent: null }),
        stored(2, {
          kind: 'agent.finished',
          runtime: 'fake',
          model: 'model',
          tools: 'write',
          chatId: null,
          resumed: false,
          killReason: null,
          tokensIn: 0,
          tokensOut: 0,
          usd: 0,
        }),
      ]);

      await world.app.get(Reconciler).reconcile(begun);

      const own = (await log.page(begun.id, { step: 'implement' })).events.filter(
        (event) => event.attemptId === attemptId,
      );
      expect(own.at(-1)).toMatchObject({ kind: 'attempt.interrupted', route: 'process died' });
      const visit = (await world.app.get(RunQueriesService).step(KEY, 'implement')).visits.at(-1);
      expect(visit).toMatchObject({ killReason: 'process died', interruption: { relaunched: true } });
    });

    it('is not relaunched when its run is halted', async () => {
      const world = await boot();
      world.app.get(RunStop).halt(KEY);

      const { run } = await cut(world);

      expect(run.status).toBe('failed');
      expect(await relaunches(world, run.id)).toHaveLength(0);
    });

    it('is not relaunched while docker is silent and no visit was stored', async () => {
      const world = await boot();
      const parked = await park(world, 'waiting', ERROR_CODES.DOCKER_UNAVAILABLE);

      await world.app.get(Reconciler).reconcileRuns();

      expect(await relaunches(world, parked.id)).toHaveLength(0);
      expect((await world.app.get(RunRepository).findRun(KEY))!.status).toBe('waiting');
    });
  });

  describe('a relaunch that ends before its step takes the run', () => {
    async function cutRun(world: TestApp) {
      const begun = await world.app.get(RunRepository).begin(KEY, 'implement');
      await world.app.get(Reconciler).reconcile(begun);
      return (await world.app.get(RunRepository).findRun(KEY))!;
    }

    /** The note of the run's latest visit, as its page serves it. */
    async function noteOf(world: TestApp) {
      const visits = (await world.app.get(RunQueriesService).step(KEY, 'implement')).visits;
      return visits.at(-1)?.interruption;
    }

    /** A resume handler that holds its command executing, so no step starts, until the test ends. Resolves when it began. */
    function holdResume(world: TestApp): Promise<void> {
      return new Promise((began) => {
        world.app.get(CommandService).register('resume', () => {
          began();
          return new Promise<undefined>((resolve) => holds.push(() => resolve(undefined)));
        });
      });
    }

    it('reads queued with no action while the relaunch executes, on the page and in the list', async () => {
      const world = await boot();
      const began = holdResume(world);
      await cutRun(world);
      await began;

      const queries = world.app.get(RunQueriesService);
      expect(await queries.flow(KEY)).toMatchObject({ state: 'waiting', stateReason: { code: 'QUEUED' }, actions: [] });
      expect((await queries.list()).runs.find((item) => item.key === KEY)).toMatchObject({
        state: 'waiting',
        stateReason: { code: 'QUEUED' },
      });
    });

    it('is left alone while its command executes', async () => {
      const world = await boot();
      const began = holdResume(world);
      await cutRun(world);
      await began;

      await world.app.get(Reconciler).reconcileAll();

      expect((await world.app.get(RunRepository).findRun(KEY))!.status).toBe('waiting');
      expect(await noteOf(world)).toMatchObject({ relaunched: true });
    });

    it('is left alone while a step of this process holds the run, then ends when none does', async () => {
      const world = await boot();
      await cutRun(world);
      await world.app.get(CommandService).idle();

      await world.app.get(Reconciler).start(() => true);
      await world.app.get(Reconciler).reconcileAll();
      expect((await world.app.get(RunRepository).findRun(KEY))!.status).toBe('waiting');

      await world.app.get(Reconciler).start(() => false);
      await world.app.get(Reconciler).reconcileAll();
      expect((await world.app.get(RunRepository).findRun(KEY))!.status).toBe('failed');
    });

    it('ends failed, waiting for a person, with a note that says so, when its command fails', async () => {
      const world = await boot();
      world.app.get(CommandService).register('resume', () => Promise.reject(new Error('prompt is missing')));
      await cutRun(world);
      await world.app.get(CommandService).idle();

      await world.app.get(Reconciler).reconcileAll();

      const queries = world.app.get(RunQueriesService);
      expect(await queries.flow(KEY)).toMatchObject({ state: 'failed', actions: expect.arrayContaining(['resume']) });
      const note = await noteOf(world);
      expect(note).toMatchObject({ relaunched: false, cause: 'start' });
      expect(interruptionSentence(note!, (iso) => iso.slice(11, 16))).toContain(
        'Not started again: the server could not start it. Resume, Replay or Skip.',
      );
      const again = (await world.app.get(RunRepository).findRun(KEY))!.revision;
      await world.app.get(Reconciler).reconcileAll();
      expect((await world.app.get(RunRepository).findRun(KEY))!.revision).toBe(again);
    });

    it('tells the dashboard when it ends a relaunch, so the run does not stay on Working', async () => {
      const world = await boot();
      world.app.get(CommandService).register('resume', () => Promise.reject(new Error('prompt is missing')));
      await cutRun(world);
      await world.app.get(CommandService).idle();
      const changed: string[] = [];
      const stop = world.app.get(LiveHub).onChanged((key) => changed.push(key));

      await world.app.get(Reconciler).reconcileAll();
      stop();

      expect(changed).toContain(KEY);
    });

    it('ends failed with the stop note when a Stop took the place of its command', async () => {
      const world = await boot();
      jest.spyOn(CommandService.prototype, 'runAccepted').mockResolvedValue();
      await cutRun(world);
      await world.app.get(CommandRepository).accept({ type: 'stop', key: KEY, payload: {}, admit: () => undefined });

      await world.app.get(Reconciler).reconcileAll();

      expect((await world.app.get(RunRepository).findRun(KEY))!.status).toBe('failed');
      expect(await noteOf(world)).toMatchObject({ relaunched: false, cause: 'stop' });
    });
  });

  describe('the timer', () => {
    it('queues one pass, not one per tick, while a direct pass holds the reconciler', async () => {
      const world = await createTestApp({ env: { RECONCILE_MS: '100' } });
      timerApp = world;
      const commands = world.app.get(CommandService);
      const recovered: string[] = [];
      const recover = jest.spyOn(commands, 'recover');
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      recover.mockImplementation(async () => {
        recovered.push('pass');
        if (recovered.length === 1) await gate;
      });
      const reconciler = world.app.get(Reconciler);
      const direct = reconciler.reconcileAll();
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      try {
        reconciler.schedule();
        jest.advanceTimersByTime(500);
      } finally {
        jest.useRealTimers();
      }

      release();
      await direct;
      await reconciler.reconcileRuns();
      await reconciler.reconcileRuns();

      expect(recovered).toEqual(['pass', 'pass']);
    });
  });
});
