import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { entities } from '../../entities';
import { migratedDatabase, type PostgresDatabase } from '../../../testing/postgres-database.spec-helpers';
import { sqliteMigrationOptions } from '../sqlite-options';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { MilestoneEntity } from '../../backlog/backlog.entities';
import { BacklogMessageEntity } from '../../backlog/planner.entities';
import { RunEntity } from '../../runs/run.entity';
import { waitingRow } from '../../runs/run-new-rows';
import { BacklogChangeTimes1800800000000 } from './1800800000000-backlog-change-times';

interface Column {
  type: string;
  nullable: boolean;
  default: string | null;
  identity: boolean;
}

interface Schema {
  columns: Map<string, Column>;
  primaryKeys: string[];
  indexes: string[];
  foreignKeys: string[];
}

type Row = Record<string, string | number | boolean | null>;

const SQLITE_TYPES: Record<string, string> = {
  integer: 'bigint',
  float: 'double precision',
  real: 'double precision',
  text: 'text',
  varchar: 'character varying',
  boolean: 'bigint',
};

/** Drops quotes, parentheses and casts, so one predicate reads the same on both engines. */
function plainPredicate(predicate: string): string {
  return predicate
    .replace(/::[a-z ]+/g, '')
    .replace(/["()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function entityBooleans(database: PostgresDatabase): Promise<Set<string>> {
  const dataSource = await new DataSource({ ...database.options, entities }).initialize();
  const booleans = dataSource.entityMetadatas.flatMap((metadata) =>
    metadata.columns
      .filter((column) => column.type === 'boolean')
      .map((column) => `${metadata.tableName}.${column.databaseName}`),
  );
  await dataSource.destroy();
  return new Set(booleans);
}

function sqliteColumn(table: string, row: Row, booleans: Set<string>, primaryCount: number): Column {
  const name = `${table}.${String(row.name)}`;
  const isBoolean = booleans.has(name);
  const primary = Number(row.pk) > 0;
  const identity = primary && primaryCount === 1 && String(row.type).toLowerCase() === 'integer';
  const given = row.dflt_value === null ? null : String(row.dflt_value);
  const fallback = isBoolean && given !== null ? (given === '0' ? 'false' : 'true') : given;
  return {
    type: isBoolean ? 'boolean' : SQLITE_TYPES[String(row.type).toLowerCase()],
    nullable: !primary && Number(row.notnull) === 0,
    default: fallback,
    identity,
  };
}

async function sqliteIndexes(dataSource: DataSource, table: string): Promise<string[]> {
  const list = await dataSource.query<Row[]>(`PRAGMA index_list("${table}")`);
  const found: string[] = [];
  for (const index of list.filter((entry) => entry.origin !== 'pk')) {
    const info = await dataSource.query<Row[]>(`PRAGMA index_info("${String(index.name)}")`);
    const columns = info.map((column) => String(column.name)).join(',');
    const created = index.origin === 'c';
    const master = await dataSource.query<Row[]>(`SELECT sql FROM sqlite_master WHERE name = ?`, [index.name]);
    const where = /\sWHERE\s(.*)$/s.exec(String(master[0]?.sql ?? ''))?.[1];
    const named = created ? String(index.name) : 'unique constraint';
    found.push(
      `${named} ${table}(${columns}) unique=${Number(index.unique) === 1} where=${plainPredicate(where ?? '')}`,
    );
  }
  return found;
}

async function readSqlite(file: string, booleans: Set<string>): Promise<Schema> {
  const dataSource = await new DataSource(sqliteMigrationOptions(file)).initialize();
  // The SQLite list is frozen and still creates http_calls, backlog_tasks and runs.split, which the PostgreSQL
  // migrations 1800900000000 and 1801100000000 drop.
  const dropped = ['http_calls', 'backlog_tasks'];
  const droppedColumns = ['runs.split'];
  const schema: Schema = { columns: new Map(), primaryKeys: [], indexes: [], foreignKeys: [] };
  const tables = await dataSource.query<{ name: string }[]>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'migrations'`,
  );
  for (const { name: table } of tables.filter(({ name }) => !dropped.includes(name))) {
    const rows = await dataSource.query<Row[]>(`PRAGMA table_info("${table}")`);
    const primaryCount = rows.filter((row) => Number(row.pk) > 0).length;
    for (const row of rows) {
      const name = `${table}.${String(row.name)}`;
      if (!droppedColumns.includes(name)) schema.columns.set(name, sqliteColumn(table, row, booleans, primaryCount));
    }
    const keys = rows.filter((row) => Number(row.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk));
    schema.primaryKeys.push(`${table}(${keys.map((row) => String(row.name)).join(',')})`);
    schema.indexes.push(...(await sqliteIndexes(dataSource, table)));
    const foreign = await dataSource.query<Row[]>(`PRAGMA foreign_key_list("${table}")`);
    schema.foreignKeys.push(
      ...foreign.map(
        (key) => `${table}.${String(key.from)} -> ${String(key.table)}.${String(key.to)} ${String(key.on_delete)}`,
      ),
    );
  }
  await dataSource.destroy();
  return schema;
}

const COLUMNS_SQL = `SELECT table_name, column_name, data_type, is_nullable, column_default, is_identity
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'migrations'`;

const KEYS_SQL = `SELECT t.relname AS table_name, i.relname AS index_name, ix.indisunique AS is_unique, ix.indisprimary AS is_primary,
    (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum) AS columns,
    pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
    EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.oid AND c.contype = 'u') AS is_constraint
  FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_class t ON t.oid = ix.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'public' AND t.relname <> 'migrations'`;

const FOREIGN_KEYS_SQL = `SELECT c.conrelid::regclass::text AS table_name, a.attname AS from_column, c.confrelid::regclass::text AS to_table,
    f.attname AS to_column, c.confdeltype AS on_delete, c.convalidated AS validated
  FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  JOIN pg_attribute f ON f.attrelid = c.confrelid AND f.attnum = c.confkey[1]
  WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;

const ON_DELETE: Record<string, string> = {
  a: 'NO ACTION',
  c: 'CASCADE',
  n: 'SET NULL',
  r: 'RESTRICT',
  d: 'SET DEFAULT',
};

function postgresColumn(row: Row): Column {
  const given = row.column_default === null ? null : plainPredicate(String(row.column_default));
  return {
    type: String(row.data_type),
    nullable: row.is_nullable === 'YES',
    default: row.is_identity === 'YES' ? null : given,
    identity: row.is_identity === 'YES',
  };
}

function postgresIndex(row: Row): string {
  const named = row.is_constraint ? 'unique constraint' : String(row.index_name);
  const where = plainPredicate(String(row.predicate ?? ''));
  return `${named} ${String(row.table_name)}(${String(row.columns)}) unique=${String(row.is_unique)} where=${where}`;
}

async function readPostgres(dataSource: DataSource): Promise<Schema> {
  const columns = await dataSource.query<Row[]>(COLUMNS_SQL);
  const keys = await dataSource.query<Row[]>(KEYS_SQL);
  const foreign = await dataSource.query<Row[]>(FOREIGN_KEYS_SQL);
  return {
    columns: new Map(
      columns.map((row) => [`${String(row.table_name)}.${String(row.column_name)}`, postgresColumn(row)]),
    ),
    primaryKeys: keys.filter((row) => row.is_primary).map((row) => `${String(row.table_name)}(${String(row.columns)})`),
    indexes: keys.filter((row) => !row.is_primary).map(postgresIndex),
    foreignKeys: foreign.map(
      (row) =>
        `${String(row.table_name)}.${String(row.from_column)} -> ${String(row.to_table)}.${String(row.to_column)} ` +
        `${ON_DELETE[String(row.on_delete)]} ${row.validated ? 'validated' : 'not valid'}`,
    ),
  };
}

/** The tables the kept-figures, checks-report, checks-pending-runs and kept-needs migrations add: no SQLite table of them exists. */
const KEPT_TABLES = [
  'chat_spend',
  'figure_quarters',
  'figure_totals',
  'ci_jobs',
  'checks_reports',
  'checks_baselines',
  'checks_pending_runs',
  'backlog_message_totals',
  'kept_needs',
];

function withoutKeptTables(schema: Schema): Schema {
  const own = (name: string): boolean =>
    KEPT_TABLES.some((table) => name.startsWith(`${table}.`) || name.startsWith(`${table}(`));
  return {
    ...schema,
    columns: new Map([...schema.columns].filter(([name]) => !own(name))),
    primaryKeys: schema.primaryKeys.filter((key) => !own(key)),
    indexes: schema.indexes.filter((index) => !KEPT_TABLES.some((table) => index.includes(` ${table}(`))),
  };
}

/** The indexes later PostgreSQL migrations add, in the form `postgresIndex` writes: no SQLite index of them exists. */
const LATER_INDEXES = [
  'IDX_backlog_decisions_backlog_id backlog_decisions(backlog_id,id) unique=false where=',
  'IDX_commands_run_state commands(run_id,state) unique=false where=',
  'IDX_runs_status runs(status) unique=false where=',
  'IDX_runs_state runs(state) unique=false where=',
  'IDX_runs_milestone_id runs(milestone_id) unique=false where=',
  'IDX_runs_created_at runs(created_at) unique=false where=',
  'IDX_runs_done_at runs(done_at) unique=false where=',
  'IDX_runs_top_created_at runs(created_at) unique=false where=parent_run_id IS NULL',
  'IDX_flaky_tests_repository_created flaky_tests(repository,created_at) unique=false where=',
  "IDX_runs_last_merge runs(backlog_id,done_at) unique=false where=task_status = 'merged' AND parent_run_id IS NULL AND done_at IS NOT NULL",
  "IDX_runs_settled_loose runs(backlog_id,task_status,created_at) unique=false where=milestone_id IS NULL AND task_status = ANY ARRAY['merged', 'skipped']",
  'IDX_runs_settled_created runs(backlog_id,milestone_id,task_status,created_at) unique=false where=',
  'IDX_runs_settled_done runs(backlog_id,milestone_id,task_status,done_at) unique=false where=',
  "IDX_runs_open_tasks runs(backlog_id) unique=false where=task_status IS NULL OR task_status <> ALL ARRAY['merged', 'skipped']",
  "IDX_backlog_events_waiting backlog_events(backlog_id) unique=false where=turn IS NULL AND kind <> 'action'",
  "IDX_backlog_events_main backlog_events(backlog_id,id) unique=false where=kind = ANY ARRAY['main-red', 'main-green']",
  "IDX_backlog_messages_waiting backlog_messages(backlog_id) unique=false where=turn IS NULL AND author = 'person'",
  "IDX_backlog_turns_open backlog_turns(backlog_id,turn_key) unique=false where=status <> 'done'",
  "IDX_commands_accepted commands(created_at) unique=false where=state= 'accepted'",
  "IDX_commands_executing commands(created_at) unique=false where=state= 'executing'",
  "IDX_commands_stops commands(run_id) unique=false where=type= 'stop' AND state= ANY ARRAY['accepted', 'executing'][]",
  'IDX_runs_workspace_kept runs(created_at,id) unique=false where=workspace IS NULL',
  'IDX_runs_files_kept runs(created_at,id) unique=false where=files_removed_at IS NULL',
  "IDX_runs_wakeable runs(created_at,id) unique=false where=status= 'waiting' OR status<> 'running' AND state IS NULL OR status<> 'running' AND state <> 'done'",
  "IDX_documents_stop_cleanup documents(run_id,id) unique=false where=kind= 'stop_cleanup'",
];

describe('the PostgreSQL initial schema', () => {
  let directory: string;
  let database: PostgresDatabase;
  let dataSource: DataSource;
  let sqlite: Schema;
  let postgres: Schema;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-schema-'));
    database = await migratedDatabase();
    sqlite = await readSqlite(join(directory, 'schema.sqlite'), await entityBooleans(database));
    dataSource = await new DataSource(database.options).initialize();
    postgres = withoutKeptTables(await readPostgres(dataSource));
  });

  afterAll(async () => {
    await dataSource.destroy();
    await database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('has the tables and columns of the last SQLite schema, and commands.seq and the columns later migrations add besides', () => {
    const extra = [...postgres.columns.keys()].filter((name) => !sqlite.columns.has(name));
    const missing = [...sqlite.columns.keys()].filter((name) => !postgres.columns.has(name));
    expect(extra.sort()).toEqual([
      'backlog_turns.placed_tokens_in',
      'backlog_turns.placed_tokens_out',
      'backlog_turns.placed_usd',
      'backlogs.changed_at',
      'backlogs.last_message_at',
      'check_commands.browser_cores',
      'check_commands.cores',
      'check_commands.queued_at',
      'commands.seq',
      'flaky_tests.repository',
      'runs.active_parts',
      'runs.checks_ms',
      'runs.ci_ms',
      'runs.eta',
      'runs.requirements_met',
      'runs.requirements_total',
      'runs.runner',
      'runs.runtimes',
      'runs.shell_edits',
      'runs.subtasks_active_ms',
      'runs.subtasks_returns',
      'runs.subtasks_tokens',
      'runs.subtasks_usd',
      'runs.tunes_checks',
      'runtime_models.contexts',
    ]);
    expect(missing).toEqual([]);
  });

  it('maps each column to the same nullability, default and mapped type', () => {
    for (const [name, column] of sqlite.columns) {
      expect({ name, ...postgres.columns.get(name) }).toEqual({ name, ...column });
    }
  });

  it('gives commands.seq an identity', () => {
    expect(postgres.columns.get('commands.seq')).toEqual({
      type: 'bigint',
      nullable: false,
      default: null,
      identity: true,
    });
  });

  it('has the same primary keys and indexes', () => {
    expect([...postgres.primaryKeys].sort()).toEqual([...sqlite.primaryKeys].sort());
    expect([...postgres.indexes].sort()).toEqual([...sqlite.indexes, ...LATER_INDEXES].sort());
  });

  it('has the foreign keys of the SQLite schema as NOT VALID, with their ON DELETE', () => {
    const expected = sqlite.foreignKeys.map((key) => `${key} not valid`);
    expect([...postgres.foreignKeys].sort()).toEqual([...expected].sort());
  });

  it('fills the change times of a backlog from its runs, milestones and messages', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 2));
    const config = new AppConfig(testEnv({}));
    const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
    // A database of its own: the migration is undone and applied again on it.
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options, entities }).initialize();
    const manager = data.manager;
    const migration = new BacklogChangeTimes1800800000000();
    const runner = data.createQueryRunner();
    // The rows are written as they were before the migration: backlogs with no change times.
    await migration.down(runner);
    const added = async (name: string) =>
      (
        await manager.query(
          `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
           VALUES ($1, 'ada', '[]', 'green', false, $2) RETURNING id`,
          [name, at(1)],
        )
      )[0].id as number;
    const busy = { id: await added('busy') };
    await added('idle');
    const run = waitingRow((row) => manager.create(RunEntity, row), config, clock, 'run-1', '/target', null, null);
    await manager.save(RunEntity, Object.assign(run, { backlogId: busy.id, updatedAt: at(5) }));
    await manager.insert(MilestoneEntity, {
      backlogId: busy.id,
      number: 1,
      title: 'M1',
      goal: '',
      status: 'active',
      queuedAfterId: null,
      createdAt: at(3),
    });
    await manager.insert(BacklogMessageEntity, {
      backlogId: busy.id,
      messageKey: 'm1',
      author: 'person',
      kind: 'message',
      text: 'hi',
      proposes: null,
      turn: null,
      attachments: '[]',
      offers: '[]',
      createdAt: at(4),
    });

    try {
      await migration.up(runner);
      const found = await manager.query('SELECT name, changed_at, last_message_at FROM backlogs ORDER BY name');
      expect(found).toEqual([
        { name: 'busy', changed_at: at(5), last_message_at: at(4) },
        { name: 'idle', changed_at: at(1), last_message_at: null },
      ]);
    } finally {
      await runner.release();
      await data.destroy();
      await own.close();
    }
  });
});
