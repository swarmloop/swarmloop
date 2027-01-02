import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { RESUME_AFTER_RESET_MS } from '../../history/waits/runtime-cooldown.repository';
import { credentialDatabase } from '../../testing/credential-database.spec-helpers';
import { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import { LimitRelease } from '../../steps/shared/limits/limit-release';
import { Reconciler } from './reconciler';
import { StartGate } from '../commands/start-gate';

const MINUTE = 60_000;
const MACHINE = { by: 'machine', level: null };

async function setup() {
  const fixture = await credentialDatabase();
  const accepted: unknown[][] = [];
  const accept = async (...call: unknown[]) => {
    accepted.push(call);
    return { replayed: false };
  };
  const none = undefined as never;
  const door = new AgentDoor(
    none,
    fixture.runs,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  );
  /** Whether the spend of every run is under MAX_RUN_USD now, and the attempt its last visit had. */
  const spend = { under: false };
  const visits = { statsOfRuns: async (ids: number[]) => new Map(ids.map((id) => [id, [{ attemptId: 'attempt-7' }]])) };
  const reconciler = new Reconciler(
    fixture.runs,
    {} as never,
    {} as never,
    fixture.config,
    fixture.db.clock,
    { accept } as never,
    {} as never,
    fixture.cooldowns,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    visits as never,
    {} as never,
    {} as never,
    new StartGate({ accept } as never, { underSpendLimit: async () => spend.under } as never, {} as never, door),
    {} as never,
    {} as never,
    fixture.runSettings,
    undefined,
    fixture.credentials,
  );
  /** A run that waits for a limit, as a limited step leaves it. */
  const waiting = async (key: string, startedBy: string | null, parentId?: number) => {
    const run = await fixture.run(key, startedBy, parentId);
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.RUNTIME_LIMIT, message: 'limited' },
    });
    return storeRun(fixture.runs, run);
  };
  /** A run that a step of the machine left waiting on a person at the spend limit. */
  const waitingOnSpend = async (key: string) => {
    const run = await fixture.run(key, null);
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'spent' },
    });
    return storeRun(fixture.runs, run);
  };
  return { ...fixture, accepted, reconciler, waiting, waitingOnSpend, spend };
}

describe('reconciler and the limits of a credential', () => {
  it("does not resume a run while its own credential cools, even when another person's has ended", async () => {
    const { db, cooldowns, accepted, reconciler, waiting } = await setup();
    try {
      const now = db.clock.now();
      await cooldowns.set({ runtime: 'claude', credential: 'ann' }, now + 60 * MINUTE, false);
      await cooldowns.set({ runtime: 'claude', credential: 'bob' }, now + 10 * MINUTE, false);
      await cooldowns.set({ runtime: 'codex', credential: 'env' }, now + 90 * MINUTE, false);
      const run = await waiting('A-1', 'ann');
      db.clock.advance(30 * MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);
      db.clock.advance(30 * MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([['resume', run.key, MACHINE, { idempotencyKey: `limit-${run.revision}` }]]);
    } finally {
      await db.close();
    }
  });

  it("resumes a subtask by its parent's starter", async () => {
    const { db, cooldowns, accepted, reconciler, run, waiting } = await setup();
    try {
      const now = db.clock.now();
      await cooldowns.set({ runtime: 'claude', credential: 'ann' }, now + 60 * MINUTE, false);
      await cooldowns.set({ runtime: 'codex', credential: 'env' }, now + 60 * MINUTE, false);
      const parent = await run('A-1', 'ann');
      const subtask = await waiting('A-1-a', null, parent.id);
      db.clock.advance(30 * MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);
      db.clock.advance(30 * MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([['resume', subtask.key, MACHINE, expect.anything()]]);
    } finally {
      await db.close();
    }
  });

  it('wakes a run by the lists its person has saved now, although its copy names the limited runtimes', async () => {
    const { db, cooldowns, accepted, reconciler, settings, waiting } = await setup();
    try {
      const now = db.clock.now();
      await cooldowns.set({ runtime: 'claude', credential: 'ann' }, now + 60 * MINUTE, false);
      await cooldowns.set({ runtime: 'codex', credential: 'env' }, now + 60 * MINUTE, false);
      const run = await waiting('A-1', 'ann');
      expect(run.agents).not.toBeNull();
      db.clock.advance(MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);
      await settings.save('ann', { agents: { main: { implement: [{ runtime: 'cursor', model: 'm-cursor' }] } } });
      await reconciler.resumeWaits();
      expect(accepted).toEqual([['resume', run.key, MACHINE, { idempotencyKey: `limit-${run.revision}` }]]);
      expect((await db.app.get(RunRepository).findRun('A-1'))?.agents).toEqual(run.agents);
    } finally {
      await db.close();
    }
  });

  it("releases the cooldown of the lists a person has saved now on Resume, not of the run's copy", async () => {
    const { db, cooldowns, config, credentials, runs, runSettings, settings, waiting } = await setup();
    try {
      const now = db.clock.now();
      await cooldowns.set({ runtime: 'claude', credential: 'ann' }, now + 60 * MINUTE, false);
      await cooldowns.set({ runtime: 'cursor', credential: 'env' }, now + 60 * MINUTE, false);
      await waiting('A-1', 'ann');
      await settings.save('ann', { agents: { main: { implement: [{ runtime: 'cursor', model: 'm-cursor' }] } } });
      await new LimitRelease(config, db.clock, cooldowns, runSettings, runs, credentials).release('A-1');
      const left = (await cooldowns.list()).map((row) => `${row.runtime}:${row.credential}`);
      expect(left).toEqual(['claude:ann']);
    } finally {
      await db.close();
    }
  });

  it('resumes an env-only run at the end, or a minute after a reset the provider named', async () => {
    const { db, cooldowns, accepted, reconciler, waiting } = await setup();
    try {
      const now = db.clock.now();
      await cooldowns.set({ runtime: 'claude', credential: 'env' }, now + 60 * MINUTE, true);
      await cooldowns.set({ runtime: 'codex', credential: 'env' }, now + 120 * MINUTE, false);
      await waiting('C-1', null);
      db.clock.advance(60 * MINUTE);
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);
      db.clock.advance(RESUME_AFTER_RESET_MS);
      await reconciler.resumeWaits();
      expect(accepted).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('resumes a run waiting at the spend limit once, when its spend is under MAX_RUN_USD again', async () => {
    const { db, config, accepted, reconciler, waitingOnSpend, spend } = await setup();
    try {
      const run = await waitingOnSpend('S-1');
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);

      spend.under = true;
      await reconciler.resumeWaits();
      const resume = ['resume', run.key, MACHINE, { idempotencyKey: `spend-attempt-7-${config.env.MAX_RUN_USD}` }];
      expect(accepted).toEqual([resume]);

      // A pass again names the same event, so the command store replays it.
      await reconciler.resumeWaits();
      expect(accepted).toEqual([resume, resume]);
    } finally {
      await db.close();
    }
  });

  it('does not resume a run that waits on a person, even when the spend is under the limit', async () => {
    const { db, accepted, reconciler, run, runs, spend } = await setup();
    try {
      const person = await run('S-2', null);
      writeRunState(person, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.REBASE_CONFLICT, message: 'conflict' },
      });
      await storeRun(runs, person);
      spend.under = true;
      await reconciler.resumeWaits();
      expect(accepted).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
