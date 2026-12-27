import { waitsOnMerge } from '../../contract/states/waits';
import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { sessionHome } from '../../history/accounts/session-group';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import { agentStateDir } from '../../sandbox/launch/launch';
import { StepEventLog } from '../../history/documents/step-event.log';
import type { StepName } from '../../contract/steps/steps';
import type { RunEntity } from '../../history/entities';
import { holdRelaunches } from '../relaunch-hold.spec-helpers';
import { seedSession } from '../memory-agent-steps';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { storedState } from '../../history/run-state';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { HOST_RETRY_MS } from '../../integrations/http';
import { CommandRepository } from '../../history/commands/command.repository';
import { CommandService } from '../../pipeline/commands/command.service';
import { PERSON_RESUME } from '../../pipeline/commands/resume-sender';
import { Reconciler } from '../../pipeline/reconciler/reconciler';
import type { AgentRunResult } from '../../agent/run/result';
import { createFlowHarness } from '../flow-harness';
import { approvedRun } from '../implement-flow.spec-helpers';
import { BlockAgentRunner } from '../result-answer';
import type { TestApp } from '../test-app';
import { assertSettled, settle } from './settle.spec-helpers';

const KEY = 'PROJ-1';

/** An agent whose first implement launch is ended by SIGTERM, as a restart or a stopped container ends it; later launches answer as the blocks do. */
class SignalAgent extends BlockAgentRunner {
  private ended = false;

  constructor(private readonly now: () => string) {
    super();
  }

  override async run(input: Parameters<BlockAgentRunner['run']>[0]): Promise<AgentRunResult> {
    const answered = await super.run(input);
    if (input.step !== 'implement' || this.ended) return answered;
    this.ended = true;
    return {
      ...answered,
      exitCode: 143,
      signal: 'SIGTERM',
      killReason: null,
      responseText: '',
      finishedAt: this.now(),
    };
  }
}

/** The visits the run stored, as step, status and why they ended. */
async function visitsOf(app: TestApp, key: string): Promise<[string, string, string | null][]> {
  const run = (await app.app.get(RunRepository).findRun(key))!;
  const stats = await app.app.get(VisitRepository).listStats(run.id);
  return stats.map((visit) => [visit.step, visit.status, visit.killReason]);
}

/** The keys of the relaunch commands stored for the run, once the executor has taken what it was given. */
async function relaunchKeys(app: TestApp): Promise<string[]> {
  await app.settled();
  const run = await app.app.get(RunRepository).findRun(KEY);
  const stored = await app.app.get(CommandRepository).listForRun(run!.id);
  return stored.flatMap((command) => (command.idempotencyKey?.startsWith('relaunch-') ? [command.idempotencyKey] : []));
}

/** What the run is settled at: `ready` when its work is done and it waits on its merge. */
async function settledAt(app: TestApp): Promise<string> {
  const { state, reason } = storedState((await app.app.get(RunRepository).findRun(KEY))!);
  return waitsOnMerge(state, reason) ? 'ready' : state;
}

describe('a server restart inside a step: the new process takes the run over through the reconciler', () => {
  describe('inside a running agent visit', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    beforeEach(async () => {
      flow = await createFlowHarness(KEY);
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('closes the cut visit as died and runs the step again, once, in the new process', async () => {
      await approvedRun(flow, KEY, 'implement');
      const begun = await flow.app.app.get(RunRepository).begin(KEY, 'implement');
      const attemptId = begun.activeAttempt!;

      await flow.restart();
      await settle(flow.app);

      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['implement', 'failed', 'process died']);
      expect(flow.app.blocks.steps.filter((step) => step === 'implement')).toHaveLength(1);
      expect((await flow.app.app.get(RunRepository).findRun(KEY))!.activeAttempt).toBeNull();
      expect(await relaunchKeys(flow.app)).toEqual([`relaunch-${attemptId}`]);
      expect(await settledAt(flow.app)).toBe('ready');
      await assertSettled(flow.app);
    });
  });

  describe('the one rule for a container a stopped server left', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    beforeEach(async () => {
      flow = await createFlowHarness(KEY);
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** An implement attempt of the run with a stored chat, as a visit that was cut after it opened its chat. */
    async function cutAttempt(): Promise<RunEntity> {
      await approvedRun(flow, KEY, 'implement');
      const begun = await flow.app.app.get(RunRepository).begin(KEY, 'implement');
      mkdirSync(agentStateDir(flow.app.root, KEY, sessionHome('implement')), { recursive: true });
      await seedSession(flow.app.app.get(AgentStepRepository), KEY, 'implement', {
        chatId: 'cut-chat',
        runtime: begun.runtime,
      });
      return begun;
    }

    /** The chat each implement launch of the new process was asked to resume. */
    function resumedChats(): (string | null | undefined)[] {
      const chats: (string | null | undefined)[] = [];
      const run = flow.app.blocks.run.bind(flow.app.blocks);
      jest.spyOn(flow.app.blocks, 'run').mockImplementation((input) => {
        if (input.step === 'implement') chats.push(input.resumeChatId);
        return run(input);
      });
      return chats;
    }

    it('ends the container the cut visit left and starts the step again in the first pass, in the chat the visit had', async () => {
      const begun = await cutAttempt();
      flow.sandbox.leave(begun.activeAttempt!);
      const chats = resumedChats();

      await flow.restart();

      expect(await flow.sandbox.calls.attemptRunning(begun.activeAttempt!)).toBe(false);
      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['implement', 'failed', 'process died']);
      expect(await relaunchKeys(flow.app)).toEqual([`relaunch-${begun.activeAttempt}`]);
      await settle(flow.app);
      expect(chats).toEqual(['cut-chat']);
    });

    it('ends the container of a visit whose result was stored before the restart, and settles the visit', async () => {
      const begun = await cutAttempt();
      flow.sandbox.leave(begun.activeAttempt!);
      await flow.app.app.get(StepEventLog).append([
        {
          payloadVersion: 1,
          eventId: 'result-1',
          runId: begun.id,
          attemptId: begun.activeAttempt!,
          step: begun.currentStep as StepName,
          occurredAt: flow.app.clock.iso(),
          parentSpanId: null,
          kind: 'agent.block',
          block: 'result',
          type: 'result',
          text: '',
        },
      ]);
      holdRelaunches(() => Promise.resolve(undefined));

      await flow.restart();

      expect(await flow.sandbox.calls.attemptRunning(begun.activeAttempt!)).toBe(false);
      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['implement', 'failed', 'process died']);
      expect((await flow.app.app.get(RunRepository).findRun(KEY))!.activeAttempt).toBeNull();
      expect(await relaunchKeys(flow.app)).toEqual([`relaunch-${begun.activeAttempt}`]);
    });

    it('stores a visit cut by a planned restart as interrupted and starts the step again', async () => {
      const begun = await cutAttempt();
      flow.sandbox.leave(begun.activeAttempt!);

      await flow.restart({ planned: true });

      expect(await flow.sandbox.calls.attemptRunning(begun.activeAttempt!)).toBe(false);
      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['implement', 'interrupted', 'process died']);
      expect(await relaunchKeys(flow.app)).toEqual([`relaunch-${begun.activeAttempt}`]);
    });
  });

  describe('the launch limit across restarts', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    beforeEach(async () => {
      flow = await createFlowHarness(KEY, { env: { MAX_LAUNCHES: '3' } });
      holdRelaunches(() => Promise.resolve(undefined));
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Claims the step and restarts the server `count` times; returns the attempt each restart cut. */
    async function restarts(count: number, planned: boolean): Promise<string[]> {
      await approvedRun(flow, KEY, 'implement');
      const attempts: string[] = [];
      for (let launch = 0; launch < count; launch += 1) {
        attempts.push((await flow.app.app.get(RunRepository).begin(KEY, 'implement')).activeAttempt!);
        await flow.restart({ planned });
      }
      return attempts;
    }

    it('starts the step again after each of four planned restarts and leaves the run not failed', async () => {
      const attempts = await restarts(4, true);

      expect((await visitsOf(flow.app, KEY)).map(([, status]) => status)).toEqual(Array(4).fill('interrupted'));
      expect((await relaunchKeys(flow.app)).sort()).toEqual(attempts.map((attempt) => `relaunch-${attempt}`).sort());
      expect((await flow.app.app.get(RunRepository).findRun(KEY))!.status).not.toBe('failed');
    });

    it('stops at MAX_LAUNCHES after deaths without a signal', async () => {
      const attempts = await restarts(4, false);

      expect((await visitsOf(flow.app, KEY)).map(([, status]) => status)).toEqual(Array(4).fill('failed'));
      expect((await relaunchKeys(flow.app)).sort()).toEqual(
        attempts
          .slice(0, 2)
          .map((attempt) => `relaunch-${attempt}`)
          .sort(),
      );
      expect((await flow.app.app.get(RunRepository).findRun(KEY))!.status).toBe('failed');
    });
  });

  describe('inside a running agent visit that a signal ends', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    let agent: SignalAgent;
    afterEach(() => {
      jest.restoreAllMocks();
    });

    beforeEach(async () => {
      agent = new SignalAgent(() => flow.app.clock.iso());
      flow = await createFlowHarness(KEY, { blocks: agent });
    });

    it("an agent ended by the restart's signal starts again", async () => {
      await approvedRun(flow, KEY, 'implement');
      await flow.app.app.get(CommandService).submit('resume', KEY, { ...PERSON_RESUME });
      await settle(flow.app);

      const waiting = await flow.app.app.get(RunRepository).findRun(KEY);
      expect(storedState(waiting!)).toMatchObject({
        state: 'waiting',
        reason: { code: ERROR_CODES.HOST_UNAVAILABLE },
      });
      expect(storedState(waiting!).reason?.retryAt).toBeDefined();

      await flow.restart();
      flow.app.clock.advance(HOST_RETRY_MS);
      await flow.app.app.get(Reconciler).resumeWaits();
      await settle(flow.app);

      const statuses = (await visitsOf(flow.app, KEY))
        .filter(([step]) => step === 'implement')
        .map(([, status]) => status);
      expect(statuses).toHaveLength(2);
      expect(statuses[0]).not.toBe('done');
      expect(statuses[1]).toBe('done');
      expect(flow.app.blocks.steps.filter((step) => step === 'implement')).toHaveLength(2);
      expect(await settledAt(flow.app)).toBe('ready');
      await assertSettled(flow.app);
    });
  });

  describe('inside checks', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    beforeEach(async () => {
      flow = await createFlowHarness(KEY, { realHost: true });
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('closes the open check rows as interrupted and starts the checks again with no wait', async () => {
      await flow.begin('merge-request');
      const begun = await flow.app.app.get(RunRepository).begin(KEY, 'checks');
      await flow.app.app.get(CheckCommandRepository).add({
        runId: begun.id,
        attemptId: begun.activeAttempt!,
        repo: 'demo',
        command: 'npm test',
        commandIndex: 0,
        status: 'running',
        startedAt: flow.app.clock.iso(),
      });

      await flow.restart();
      await settle(flow.app);

      const stored = await flow.app.app.get(CheckCommandRepository).list(begun.id);
      expect(stored.map((row) => row.status)).toEqual(['interrupted']);
      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['checks', 'failed', 'process died']);
      expect(storedState((await flow.app.app.get(RunRepository).findRun(KEY))!).reason?.code).not.toBe('RECOVERING');
      expect(await settledAt(flow.app)).toBe('ready');
      await assertSettled(flow.app);
    });
  });

  describe('inside a server pass', () => {
    let flow: Awaited<ReturnType<typeof createFlowHarness>>;
    beforeEach(async () => {
      flow = await createFlowHarness(KEY, { realHost: true });
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('commit: the pass the restart cut is taken over and the run settles', async () => {
      await flow.begin('merge-request');
      await flow.app.app.get(RunRepository).begin(KEY, 'commit');

      await flow.restart();
      await settle(flow.app);

      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['commit', 'failed', 'process died']);
      expect((await flow.app.app.get(RunRepository).findRun(KEY))!.activeAttempt).toBeNull();
      expect(await settledAt(flow.app)).toBe('ready');
      await assertSettled(flow.app);
    });

    it('merge request: the new process finds or opens the one request and ends with it', async () => {
      await flow.begin('merge-request');
      await flow.app.app.get(RunRepository).begin(KEY, 'merge-request');

      await flow.restart();
      await settle(flow.app);

      expect((await visitsOf(flow.app, KEY))[0]).toEqual(['merge-request', 'failed', 'process died']);
      expect(flow.host.opened).toBe(1);
      expect(await settledAt(flow.app)).toBe('ready');
      await assertSettled(flow.app);
    });
  });
});
