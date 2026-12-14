import { DataSource } from 'typeorm';
import { AppConfig, type SwarmloopEnv } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedCall, seedPingCall, seedTurnCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { storedState } from '../../../history/run-state';
import { save } from '../../../testing/runs.spec-helpers';
import { SpendLimit } from './spend-limit';

async function withLimit(
  env: Partial<SwarmloopEnv>,
  test: (
    limit: SpendLimit,
    run: { id: number; key: string },
    calls: AgentCallRepository,
    data: DataSource,
    runs: RunRepository,
  ) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    const runs = db.app.get(RunRepository);
    const calls = db.app.get(AgentCallRepository);
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root, ...env }));
    const run = await save(runs, 'proj-1', 'implement', 'running');
    const data = db.app.get(DataSource);
    await test(
      new SpendLimit(runs, db.app.get(DocumentRepository), db.app.get(BacklogChatRepository), config),
      run,
      calls,
      data,
      runs,
    );
  } finally {
    await db.close();
  }
}

describe('SpendLimit.overLimit', () => {
  it('stops a run whose logged cost reaches MAX_RUN_USD', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, run, calls) => {
      await seedCall(calls, { runKey: run.key, usd: 1.5 });
      expect(await limit.overLimit(run)).toBeNull();
      await seedCall(calls, { runKey: run.key, usd: 0.5 });
      expect(await limit.overLimit(run)).toBe(
        'spent $2.00 of MAX_RUN_USD $2.00. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself',
      );
    }));

  it('counts the pings of the run toward the limit', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, run, calls, data) => {
      await seedCall(calls, { runKey: run.key, usd: 1.5 });
      await seedPingCall(data, calls, { runKey: run.key, usd: 0.5 });
      expect(await limit.overLimit(run)).toContain('MAX_RUN_USD');
    }));

  it('reads only the rows of its own run', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, run, calls) => {
      await seedCall(calls, { runKey: 'other-run', usd: 9, output: 999 });
      expect(await limit.overLimit(run)).toBeNull();
    }));

  it('gives null for a run that is not stored', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit) => {
      expect(await limit.overLimit({ id: 9999 })).toBeNull();
    }));
});

describe('SpendLimit.turnOverLimit', () => {
  it('stops a turn whose logged cost reaches MAX_RUN_USD, in words that name the limit and what clears it', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, _run, calls) => {
      await seedTurnCall(calls, { turnKey: 'turn-a', usd: 1.5 });
      expect(await limit.turnOverLimit('turn-a')).toBeNull();
      await seedTurnCall(calls, { turnKey: 'turn-a', usd: 0.5 });
      expect(await limit.turnOverLimit('turn-a')).toBe(
        'spent $2.00 of MAX_RUN_USD $2.00. Resume runs the turn past the limit; a higher MAX_RUN_USD lets the planner go on by itself',
      );
    }));

  it('reads only the rows of its own turn', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, _run, calls) => {
      await seedTurnCall(calls, { turnKey: 'turn-b', usd: 5 });
      expect(await limit.turnOverLimit('turn-a')).toBeNull();
    }));
});

describe('SpendLimit.spendStop', () => {
  it('stores a run over MAX_RUN_USD waiting on a person with SPEND_LIMIT, in words that name the limit, the spend and what clears it', () =>
    withLimit({ MAX_RUN_USD: 2 }, async (limit, run, calls, _data, runs) => {
      await seedCall(calls, { runKey: run.key, usd: 2.5 });

      expect(await limit.spendStop(run.key, 'checks')).toContain('over the spend limit');

      const stored = await runs.findRun(run.key);
      expect(storedState(stored!)).toMatchObject({
        state: 'waiting',
        reason: {
          code: 'SPEND_LIMIT',
          on: 'person',
          message:
            'spent $2.50 of MAX_RUN_USD $2.00. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself',
        },
      });
      expect(stored?.currentStep).toBe('checks');
    }));

  it('fails a run released for a code that has no row in the table of waits', () =>
    withLimit({}, async (limit, run, _calls, _data, runs) => {
      await limit.block((await runs.findRun(run.key))!, 'implement', 'WORKSPACE_LOST', 'the worktree is gone');

      expect(storedState((await runs.findRun(run.key))!)).toMatchObject({
        state: 'failed',
        reason: { code: 'WORKSPACE_LOST' },
      });
    }));
});
