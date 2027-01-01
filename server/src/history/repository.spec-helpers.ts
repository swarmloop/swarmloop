import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { Clock } from '../core/clock';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { HistoryModule } from './history.module';
import { LiveModule } from '../live/live.module';
import { closeMigratedDatabase, seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import type { VisitDraft } from './visits/visit';
import { AgentCallRepository } from './agent-calls/agent-call.repository';
import type { CallStart } from './agent-calls/agent-call';
import { DataSource } from 'typeorm';

export async function repositoryDatabase(env: Partial<SwarmloopEnv> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-repository-'));
  await seedMigratedDatabase(root);
  const clock = new FakeClock();
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root, ...env }));

  @Global()
  @Module({
    providers: [
      { provide: AppConfig, useValue: config },
      { provide: Clock, useValue: clock },
    ],
    exports: [AppConfig, Clock],
  })
  class RepositoryConfigModule {}

  try {
    const app = await Test.createTestingModule({
      imports: [RepositoryConfigModule, LiveModule, HistoryModule],
    }).compile();
    return {
      app,
      root,
      clock,
      config,
      async close() {
        try {
          await app.close();
        } finally {
          await closeMigratedDatabase(root);
          rmSync(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await closeMigratedDatabase(root);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** Seeds one finished call of the log, as the launcher writes it, and returns its id for a visit's `callIds`. */
export async function repositoryCall(app: {
  get(token: typeof AgentCallRepository): AgentCallRepository;
}): Promise<number> {
  const calls = app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: '2026-01-01T00:00:00.000Z',
    chatId: 'chat-1',
    resumed: false,
    runtime: 'claude',
    model: 'test-model',
    requestText: 'request',
  });
  await calls.finish(id, {
    endKind: 'done',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    responseText: 'response',
  });
  return id;
}

/** Seeds one finished call that cost `usd`, with the fields of `values` over the defaults, and returns its id. */
export async function repositoryPaidCall(
  app: Parameters<typeof repositoryCall>[0],
  values: Partial<CallStart>,
  usd: number,
) {
  const calls = app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: '2026-01-01T00:00:00.000Z',
    resumed: false,
    runtime: 'claude',
    model: 'm',
    requestText: '',
    ...values,
  });
  await calls.addRequest(id, {
    model: 'm',
    input: 1,
    cacheRead: 2,
    cacheWrite: 3,
    output: 4,
    usd,
    price: { input: 5, output: 25 },
  });
  await calls.finish(id, {
    endKind: 'done',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 500,
    responseText: '',
  });
  return id;
}

export function repositoryVisit(): VisitDraft {
  return {
    step: 'code-review',
    model: 'test-model',
    mode: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    status: 'done',
    exitCode: 0,
    killReason: null,
    tokensIn: 2,
    tokensOut: 3,
    usd: 0,
    samples: [{ sampledAt: '2026-01-01T00:00:00.000Z', cpuPercent: 10, rssBytes: 100, source: 'agent' }],
    document: { kind: 'review_report', fileName: 'report.md', body: 'first report' },
    resumed: false,
  };
}

/**
 * A step's open row: a status with no visit yet, as a visit's first event writes it. The run's own write may have
 * written its current step's row already, so the row is set to the status when it exists. Returns its id.
 */
export async function repositoryOpenRow(
  app: { get(token: typeof DataSource): DataSource },
  runId: number,
  step: string,
  status: string,
): Promise<number> {
  const rows: { id: number }[] = await app.get(DataSource).query(
    `INSERT INTO step_stats (run_id, step, status) VALUES ($1, $2, $3)
       ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO UPDATE SET status = EXCLUDED.status
       RETURNING id`,
    [runId, step, status],
  );
  return rows[0].id;
}
