import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { MilestoneReadyWork1804300000000 } from './1804300000000-milestone-ready-work';

const AT = '2026-12-20T10:00:00.000Z';

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  try {
    await new MilestoneReadyWork1804300000000().up(runner);
  } finally {
    await runner.release();
  }
}

describe('MilestoneReadyWork1804300000000', () => {
  it('gives a stored planner milestone its proposing turn, leaves a page-made one empty, and runs twice', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const [{ id: backlogId }] = await data.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('shop', 'ada', '[]', 'ok', true, $1::text) RETURNING id`,
        [AT],
      );
      for (const number of [1, 2]) {
        await data.query(
          `INSERT INTO backlog_milestones (backlog_id, number, title, goal, status, created_at) VALUES ($1, $2, 'm', 'g', 'active', $3)`,
          [backlogId, number, AT],
        );
      }
      await data.query(
        `INSERT INTO backlog_events (backlog_id, event_key, kind, facts, created_at) VALUES ($1, 'action:a', 'action', $2, $3)`,
        [backlogId, JSON.stringify({ action: 'propose milestone', milestone: 'M1', turn: 'turn-7' }), AT],
      );

      await migrate(data);
      await migrate(data);

      const found = await data.query<{ number: number; proposed_turn: string | null; work_mark: string | null }[]>(
        'SELECT number::int AS number, proposed_turn, work_mark FROM backlog_milestones ORDER BY number',
      );
      expect(found).toEqual([
        { number: 1, proposed_turn: 'turn-7', work_mark: null },
        { number: 2, proposed_turn: null, work_mark: null },
      ]);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
