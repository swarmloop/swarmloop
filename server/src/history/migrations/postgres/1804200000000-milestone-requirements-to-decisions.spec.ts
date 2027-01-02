import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { MilestoneRequirementsToDecisions1804200000000 } from './1804200000000-milestone-requirements-to-decisions';

const AT = '2026-12-20T10:00:00.000Z';
const LONG = 'the whole text of a requirement '.repeat(20);

async function inDatabase(check: (data: DataSource) => Promise<void>): Promise<void> {
  const own = await migratedDatabase();
  const data = await new DataSource({ ...own.options }).initialize();
  try {
    await check(data);
  } finally {
    await data.destroy();
    await own.close();
  }
}

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new MilestoneRequirementsToDecisions1804200000000().up(runner);
  } finally {
    await runner.release();
  }
}

async function insertId(data: DataSource, sql: string, values: unknown[]): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(`${sql} RETURNING id`, values);
  return Number(rows[0].id);
}

async function milestone(data: DataSource, backlog: number, number: number, status: string): Promise<number> {
  return insertId(
    data,
    `INSERT INTO backlog_milestones (backlog_id, number, title, goal, status, created_at) VALUES ($1, $2, 'm', 'g', $3, $4)`,
    [backlog, number, status, AT],
  );
}

async function requirement(data: DataSource, milestoneId: number, ref: string, text: string, status: string) {
  await data.query(`INSERT INTO backlog_requirements (milestone_id, ref, text, status) VALUES ($1, $2, $3, $4)`, [
    milestoneId,
    ref,
    text,
    status,
  ]);
}

async function task(
  data: DataSource,
  backlog: number,
  slug: string,
  own: { covers?: string[]; refs?: string[]; settled?: string },
): Promise<number> {
  return insertId(
    data,
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state, backlog_id, task_id, covers, depends_refs, task_status)
     VALUES ($1, 'waiting', 'requirements', 'claude', 'github', $2, $2, 'working', $3, $7, $4, $5, $6)`,
    [slug, AT, backlog, JSON.stringify(own.covers ?? []), JSON.stringify(own.refs ?? []), own.settled ?? null, slug],
  );
}

interface Seeded {
  backlog: number;
  waiting: number;
  first: number;
  second: number;
  merged: number;
}

async function seed(data: DataSource): Promise<Seeded> {
  const backlog = await insertId(
    data,
    `INSERT INTO backlogs (name, owner, repositories, merge_mode, created_at) VALUES ('shop', 'ada', '[]', 'green', $1)`,
    [AT],
  );
  const active = await milestone(data, backlog, 1, 'active');
  const accepted = await milestone(data, backlog, 2, 'accepted');
  await requirement(data, active, 'M1.R1', 'Orders can be placed', 'open');
  await requirement(data, active, 'M1.R2', LONG, 'ready');
  await requirement(data, active, 'M1.R3', 'Orders can be listed', 'closed');
  await requirement(data, active, 'M1.R4', 'No task covers this', 'open');
  await requirement(data, accepted, 'M2.R1', 'An old one, left open', 'open');
  const first = await task(data, backlog, 'first', { covers: ['M1.R1'] });
  const second = await task(data, backlog, 'second', { covers: ['M1.R1', 'M1.R3'] });
  const merged = await task(data, backlog, 'merged', { covers: ['M1.R1'], settled: 'merged' });
  const waiting = await task(data, backlog, 'waiting', { refs: ['M1.R1', 'M1.R3', 'M1.R4'], covers: ['M1.R3'] });
  return { backlog, waiting, first, second, merged };
}

const decisions = (data: DataSource) =>
  data.query<Array<{ text: string; who: string; milestone: number; said_by: string; ended_at: string | null }>>(
    `SELECT text, who, milestone, said_by, ended_at FROM backlog_decisions ORDER BY id`,
  );

const edges = async (data: DataSource, run: number) =>
  (
    await data.query<Array<{ depends_on_run_id: string; chained: boolean }>>(
      `SELECT depends_on_run_id, chained FROM run_dependencies WHERE run_id = $1 ORDER BY depends_on_run_id`,
      [run],
    )
  ).map((row) => ({ on: Number(row.depends_on_run_id), chained: row.chained }));

describe('MilestoneRequirementsToDecisions1804200000000', () => {
  it('writes each open requirement of a milestone not accepted as a decision of the planner, with its whole text', () =>
    inDatabase(async (data) => {
      await seed(data);
      await migrate(data);
      expect(await decisions(data)).toEqual([
        { text: 'Orders can be placed', who: 'ada', milestone: 1, said_by: 'planner', ended_at: null },
        { text: LONG, who: 'ada', milestone: 1, said_by: 'planner', ended_at: null },
        { text: 'No task covers this', who: 'ada', milestone: 1, said_by: 'planner', ended_at: null },
      ]);
    }));

  it('makes a task that waited for a requirement wait for the unsettled tasks that cover it, and for no other', () =>
    inDatabase(async (data) => {
      const { waiting, first, second, merged } = await seed(data);
      await migrate(data);
      expect(await edges(data, waiting)).toEqual([
        { on: first, chained: false },
        { on: second, chained: false },
      ]);
      expect(await edges(data, merged)).toEqual([]);
    }));

  it('turns a file-chain edge to a covering task into the written dependency', () =>
    inDatabase(async (data) => {
      const { waiting, first, second } = await seed(data);
      await data.query(`INSERT INTO run_dependencies (run_id, depends_on_run_id, chained) VALUES ($1, $2, true)`, [
        waiting,
        first,
      ]);
      await migrate(data);
      expect(await edges(data, waiting)).toEqual([
        { on: first, chained: false },
        { on: second, chained: false },
      ]);
    }));

  it('adds nothing when it runs again, and changes no other row', () =>
    inDatabase(async (data) => {
      const { waiting } = await seed(data);
      await migrate(data);
      const before = { lines: await decisions(data), edges: await edges(data, waiting) };
      const requirements = await data.query(`SELECT * FROM backlog_requirements ORDER BY id`);
      await migrate(data);
      expect({ lines: await decisions(data), edges: await edges(data, waiting) }).toEqual(before);
      expect(await data.query(`SELECT * FROM backlog_requirements ORDER BY id`)).toEqual(requirements);
    }));
});
