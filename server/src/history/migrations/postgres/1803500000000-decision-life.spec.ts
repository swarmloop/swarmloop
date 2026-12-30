import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { DecisionLife1803500000000 } from './1803500000000-decision-life';

const SINCE = '2026-12-28T10:00:00.000Z';
const LINK = 'web-task depends on api-task: both change src/a.ts';
const OLD = 'Use SQLite for the cache';
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface Line {
  text: string;
  ended_at: string | null;
  end_reason: string | null;
}

async function linesOf(data: DataSource): Promise<Line[]> {
  return data.query<Line[]>('SELECT text, ended_at, end_reason FROM backlog_decisions ORDER BY id');
}

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  await new DecisionLife1803500000000().up(runner);
  await runner.release();
}

describe('DecisionLife1803500000000', () => {
  it('ends a link line with its time and reason, leaves an old line open, and keeps the time on a second run', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const [{ id: backlogId }] = await data.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('shop', 'ada', '[]', 'ok', true, $1::text) RETURNING id`,
        [SINCE],
      );
      for (const text of [LINK, OLD]) {
        await data.query(
          `INSERT INTO backlog_decisions (backlog_id, text, who, created_at) VALUES ($1, $2, 'planner', $3)`,
          [backlogId, text, SINCE],
        );
      }

      await migrate(data);
      const [link, old] = await linesOf(data);
      expect(link).toMatchObject({ text: LINK, end_reason: 'the link itself holds it' });
      expect(link.ended_at).toMatch(ISO_UTC);
      expect(old).toEqual({ text: OLD, ended_at: null, end_reason: null });

      await migrate(data);
      expect(await linesOf(data)).toEqual([link, old]);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
