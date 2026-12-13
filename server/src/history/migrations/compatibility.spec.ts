import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { DataSourceOptions } from 'typeorm';
import { DataSource } from 'typeorm';
import {
  AgentExchangeEntity,
  CheckoutEntity,
  DocumentEntity,
  FlowEntity,
  HttpCallEntity,
  LoopEventEntity,
  PasteEntity,
  ResourceSampleEntity,
  RunEntity,
  StepEventEntity,
  StepStatEntity,
} from '../entities';
import { UserSettingEntity } from '../accounts/connection-entities';
import { historyDatabaseOptions } from '../history.module';

async function withDataSource<T>(options: DataSourceOptions, use: (dataSource: DataSource) => Promise<T>): Promise<T> {
  const dataSource = new DataSource(options);
  await dataSource.initialize();
  try {
    return await use(dataSource);
  } finally {
    await dataSource.destroy();
  }
}

async function insertOneRowPerTable(dataSource: DataSource): Promise<void> {
  const at = '2026-01-01T00:00:00.000Z';
  await dataSource.getRepository(RunEntity).insert({
    key: 'run-1',
    status: 'running',
    state: 'working',
    currentStep: 'research',
    runtime: 'cursor',
    codeHost: 'gitlab',
    agents: { main: { plan: [{ runtime: 'claude', model: 'opus' }] } },
    createdAt: at,
    updatedAt: at,
  });
  await dataSource.getRepository(DocumentEntity).insert({
    runId: 1,
    stepStatId: 1,
    kind: 'plan',
    attempt: 1,
    body: 'body',
    path: 'plan.md',
    createdAt: at,
  });
  await dataSource.getRepository(StepStatEntity).insert({
    runId: 1,
    step: 'research',
    attempt: 1,
    startedAt: at,
    finishedAt: at,
    durationMs: 1000,
    status: 'done',
  });
  await dataSource.getRepository(ResourceSampleEntity).insert({
    stepStatId: 1,
    sampledAt: at,
    cpuPercent: 12.5,
    rssBytes: 1024,
  });
  await dataSource.getRepository(AgentExchangeEntity).insert({
    stepStatId: 1,
    model: 'model',
    startedAt: at,
    finishedAt: at,
    durationMs: 1000,
  });
  await dataSource.getRepository(LoopEventEntity).insert({
    runId: 1,
    counter: 'returns',
    attempt: 1,
    reason: 'reason',
    createdAt: at,
  });
  await dataSource.getRepository(HttpCallEntity).insert({
    runId: 1,
    stepStatId: 1,
    provider: 'gitlab',
    method: 'GET',
    url: 'https://gitlab.example',
    durationMs: 100,
    createdAt: at,
  });
  await dataSource.getRepository(PasteEntity).insert({ runKey: 'run-1', url: 'https://paste.example', body: 'body' });
  await dataSource.getRepository(CheckoutEntity).insert({ name: 'main', path: '/work/main' });
  await dataSource.getRepository(FlowEntity).insert({ runId: 1, phases: '[]', createdAt: at });
  await dataSource.getRepository(StepEventEntity).insert({
    runId: 1,
    attemptId: 'attempt-1',
    step: 'research',
    seq: 1,
    kind: 'attempt.started',
    payload: '{}',
    occurredAt: at,
    recordedAt: at,
  });
  await dataSource.getRepository(UserSettingEntity).insert({ login: 'ada', key: 'agents', value: '{}' });
}

/**
 * The table `backlog_tasks` is the one exception: no entity maps it any more, but the migrations keep it for one release
 * so that a rollback finds it (backlog item `drop-backlog-tasks`), so a database that synchronize built has none.
 */
const KEPT_TABLE = 'backlog_tasks';

async function snapshot(dataSource: DataSource) {
  const schema = await dataSource.query(
    `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name NOT IN ('migrations', '${KEPT_TABLE}') ORDER BY type, name`,
  );
  const rows: Record<string, unknown[]> = {};
  for (const metadata of dataSource.entityMetadatas) {
    rows[metadata.tableName] = await dataSource.query(`SELECT * FROM "${metadata.tableName}" ORDER BY rowid`);
  }
  return { schema, rows };
}

/**
 * The kept figures are counted from the rows that exist: the seeded run has one step of 1000 ms and one return, and
 * the rows counted into it are marked kept. Nothing else changes.
 */
function counted(before: Awaited<ReturnType<typeof snapshot>>) {
  const rows = structuredClone(before.rows) as Record<string, Record<string, unknown>[]>;
  Object.assign(rows['runs'][0], { active_ms: 1000, returns: 1 });
  Object.assign(rows['step_stats'][0], { report_ms: 1000, kept: 1 });
  Object.assign(rows['loop_events'][0], { kept: 1 });
  return { schema: before.schema, rows };
}

describe('history migrations on a database built by synchronize', () => {
  it('leave the schema and the rows unchanged', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-compat-'));
    try {
      const before = await withDataSource(
        { ...historyDatabaseOptions(root), synchronize: true, migrationsRun: false },
        async (dataSource) => {
          await insertOneRowPerTable(dataSource);
          return snapshot(dataSource);
        },
      );
      const after = await withDataSource(historyDatabaseOptions(root), snapshot);
      expect(after).toEqual(counted(before));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
