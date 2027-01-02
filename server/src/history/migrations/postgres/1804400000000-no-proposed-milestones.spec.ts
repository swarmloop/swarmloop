import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { NoProposedMilestones1804400000000 } from './1804400000000-no-proposed-milestones';

const AT = '2026-12-20T10:00:00.000Z';
const NOT_STARTED = JSON.stringify({ code: 'NOT_STARTED', message: '', on: 'backlog' });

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
    await new NoProposedMilestones1804400000000().up(runner);
  } finally {
    await runner.release();
  }
}

async function insertId(data: DataSource, sql: string, values: unknown[]): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(`${sql} RETURNING id`, values);
  return Number(rows[0].id);
}

async function milestone(
  data: DataSource,
  backlog: number,
  number: number,
  status: string,
  after: number | null = null,
): Promise<number> {
  return insertId(
    data,
    `INSERT INTO backlog_milestones (backlog_id, number, title, goal, status, queued_after_id, created_at) VALUES ($1, $2, $5, $6, $3, $4, $7)`,
    [backlog, number, status, after, `Title ${number}`, `Goal ${number}`, AT],
  );
}

type Kind = 'unstarted' | 'running' | 'merged' | 'skipped';

async function task(
  data: DataSource,
  backlog: number,
  milestoneId: number | null,
  slug: string,
  kind: Kind,
  position: number,
): Promise<number> {
  const planned = kind === 'unstarted' || kind === 'skipped';
  return insertId(
    data,
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state, state_reason, backlog_id,
       milestone_id, task_id, position, prompt, task_status)
     VALUES ($1, 'waiting', 'requirements', 'claude', 'github', $2, $2, $3, $4, $5, $6, $10, $7, $8, $9)`,
    [
      slug,
      AT,
      planned ? 'waiting' : 'working',
      planned ? NOT_STARTED : null,
      backlog,
      milestoneId,
      position,
      `Brief of ${slug}`,
      kind === 'merged' || kind === 'skipped' ? kind : null,
      slug,
    ],
  );
}

async function decision(data: DataSource, backlog: number, number: number, text: string, saidBy: string) {
  await data.query(
    `INSERT INTO backlog_decisions (backlog_id, text, who, created_at, milestone, said_by) VALUES ($1, $2, 'ada', $3, $4, $5)`,
    [backlog, text, AT, number, saidBy],
  );
}

async function seed(data: DataSource): Promise<number> {
  const backlog = await insertId(
    data,
    `INSERT INTO backlogs (name, owner, repositories, merge_mode, created_at) VALUES ('shop', 'ada', '[]', 'green', $1)`,
    [AT],
  );
  const active = await milestone(data, backlog, 1, 'active');
  await milestone(data, backlog, 2, 'queued', active);
  await task(data, backlog, null, 'item-a', 'unstarted', 3);
  const m3 = await milestone(data, backlog, 3, 'proposed');
  await task(data, backlog, m3, 'done-3', 'merged', 1);
  await task(data, backlog, m3, 'later-3', 'unstarted', 2);
  const m4 = await milestone(data, backlog, 4, 'proposed');
  await task(data, backlog, m4, 'going-4', 'running', 1);
  await task(data, backlog, m4, 'later-4', 'unstarted', 2);
  const m5 = await milestone(data, backlog, 5, 'proposed');
  await task(data, backlog, m5, 'first-5', 'unstarted', 1);
  const m6 = await milestone(data, backlog, 6, 'proposed');
  await task(data, backlog, m6, 'skipped-6', 'skipped', 1);
  await milestone(data, backlog, 7, 'proposed');
  await decision(data, backlog, 3, 'Use the queue', 'person');
  await decision(data, backlog, 5, 'Keep it small', 'planner');
  await decision(data, backlog, 7, 'Name it well', 'planner');
  return backlog;
}

const milestones = async (data: DataSource) =>
  (
    await data.query<Array<{ number: number; status: string; queued_after_id: number | null }>>(
      `SELECT number, status, queued_after_id FROM backlog_milestones ORDER BY number`,
    )
  ).map((row) => ({ number: Number(row.number), status: row.status }));

const items = (data: DataSource) =>
  data.query<Array<{ task_id: string; position: number; milestone_id: number | null; prompt: string; state: string }>>(
    `SELECT task_id, position, milestone_id, prompt, state FROM runs WHERE milestone_id IS NULL ORDER BY position, id`,
  );

const snapshot = async (data: DataSource) => ({
  milestones: await data.query(`SELECT * FROM backlog_milestones ORDER BY number`),
  runs: await data.query(`SELECT * FROM runs ORDER BY id`),
  decisions: await data.query(`SELECT * FROM backlog_decisions ORDER BY id`),
});

describe('NoProposedMilestones1804400000000', () => {
  it('queues a milestone with a running task, accepts one with a settled task, and deletes the others', () =>
    inDatabase(async (data) => {
      await seed(data);
      await migrate(data);
      expect(await milestones(data)).toEqual([
        { number: 1, status: 'active' },
        { number: 2, status: 'queued' },
        { number: 3, status: 'accepted' },
        { number: 4, status: 'queued' },
        { number: 6, status: 'accepted' },
      ]);
      const [queued] = await data.query(
        `SELECT m.queued_after_id, p.number FROM backlog_milestones m JOIN backlog_milestones p ON p.id = m.queued_after_id WHERE m.number = 4`,
      );
      expect(Number(queued.number)).toBe(2);
    }));

  it('makes the unstarted tasks backlog items after the existing ones, in milestone order, with the milestone and its decisions at the end of the brief', () =>
    inDatabase(async (data) => {
      await seed(data);
      await migrate(data);
      const rows = await items(data);
      expect(rows.map((row) => [row.task_id, Number(row.position), row.state])).toEqual([
        ['item-a', 3, 'waiting'],
        ['later-3', 4, 'waiting'],
        ['later-4', 5, 'waiting'],
        ['first-5', 6, 'waiting'],
        ['m7-title-7', 7, 'waiting'],
      ]);
      expect(rows[0].prompt).toBe('Brief of item-a');
      expect(rows[1].prompt).toBe(
        'Brief of later-3\n\nMilestone M3: Title 3\nGoal: Goal 3\nDecisions that held for it:\n- Use the queue (said by ada)',
      );
      expect(rows[3].prompt).toContain('- Keep it small (said by the planner)');
      expect(rows[4].prompt).toBe(
        'Milestone M7: Title 7\nGoal: Goal 7\nDecisions that held for it:\n- Name it well (said by the planner)',
      );
    }));

  it('gives a milestone with no task one item with a planned flow, and ends the decisions of an accepted or a deleted milestone only', () =>
    inDatabase(async (data) => {
      await seed(data);
      await migrate(data);
      const flows = await data.query(
        `SELECT f.run_id FROM flows f JOIN runs r ON r.id = f.run_id WHERE r.task_id = 'm7-title-7'`,
      );
      expect(flows).toHaveLength(1);
      const ended = await data.query<Array<{ milestone: number; end_reason: string | null }>>(
        `SELECT milestone, end_reason FROM backlog_decisions ORDER BY id`,
      );
      expect(ended.map((row) => [Number(row.milestone), row.end_reason])).toEqual([
        [3, 'milestone accepted'],
        [5, 'milestone deleted'],
        [7, 'milestone deleted'],
      ]);
    }));

  it('changes nothing when it runs again', () =>
    inDatabase(async (data) => {
      await seed(data);
      await migrate(data);
      const before = await snapshot(data);
      await migrate(data);
      expect(await snapshot(data)).toEqual(before);
    }));
});
