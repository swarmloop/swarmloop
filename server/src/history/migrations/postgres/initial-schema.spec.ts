import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { entities } from '../../entities';
import { migratedDatabase, type PostgresDatabase } from '../../../testing/postgres-database.spec-helpers';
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

type Row = Record<string, string | number | boolean | null>;

/** Drops quotes, parentheses and casts, so a default reads the same however PostgreSQL writes it. */
function plainPredicate(predicate: string): string {
  return predicate
    .replace(/::[a-z ]+/g, '')
    .replace(/["()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const COLUMNS_SQL = `SELECT table_name, column_name, data_type, is_nullable, column_default, is_identity
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'migrations'`;

function postgresColumn(row: Row): Column {
  const given = row.column_default === null ? null : plainPredicate(String(row.column_default));
  return {
    type: String(row.data_type),
    nullable: row.is_nullable === 'YES',
    default: row.is_identity === 'YES' ? null : given,
    identity: row.is_identity === 'YES',
  };
}

async function readPostgres(dataSource: DataSource): Promise<Map<string, Column>> {
  const columns = await dataSource.query<Row[]>(COLUMNS_SQL);
  return new Map(columns.map((row) => [`${String(row.table_name)}.${String(row.column_name)}`, postgresColumn(row)]));
}

describe('the PostgreSQL initial schema', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;
  let columns: Map<string, Column>;

  beforeAll(async () => {
    database = await migratedDatabase();
    dataSource = await new DataSource(database.options).initialize();
    columns = await readPostgres(dataSource);
  });

  afterAll(async () => {
    await dataSource.destroy();
    await database.close();
  });

  it('gives commands.seq an identity', () => {
    expect(columns.get('commands.seq')).toEqual({
      type: 'bigint',
      nullable: false,
      default: null,
      identity: true,
    });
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
