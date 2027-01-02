import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The turn that proposed each stored milestone, taken from the record of its `propose milestone` action; a milestone a
 * person made on the page has none. The latest record of a number wins, and a milestone that has its turn is left as it is.
 */
const PROPOSED_TURNS = `
UPDATE backlog_milestones m SET proposed_turn = found.turn
FROM (
  SELECT DISTINCT ON (e.backlog_id, e.facts::json->>'milestone')
    e.backlog_id, e.facts::json->>'milestone' AS milestone, e.facts::json->>'turn' AS turn
  FROM backlog_events e
  WHERE e.kind = 'action' AND e.facts::json->>'action' = 'propose milestone' AND e.facts::json->>'turn' IS NOT NULL
  ORDER BY e.backlog_id, e.facts::json->>'milestone', e.id DESC
) found
WHERE found.backlog_id = m.backlog_id AND found.milestone = 'M' || m.number AND m.proposed_turn IS NULL`;

/**
 * The mark of the last task that joined a milestone, which names its work in the key of `milestone-ready`, and the turn
 * that proposed it. The indexes serve the read of a person's messages of a milestone, by its turn and by its time; a message a turn took has its turn.
 */
export class MilestoneReadyWork1804300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlog_milestones" ADD COLUMN IF NOT EXISTS "work_mark" text`);
    await queryRunner.query(`ALTER TABLE "backlog_milestones" ADD COLUMN IF NOT EXISTS "proposed_turn" text`);
    await queryRunner.query(PROPOSED_TURNS);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_backlog_messages_person_turn" ON "backlog_messages" ("backlog_id", "turn") WHERE "author" = 'person' AND "turn" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_backlog_messages_person_created" ON "backlog_messages" ("backlog_id", "created_at") WHERE "author" = 'person' AND "turn" IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_backlog_messages_person_created"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_backlog_messages_person_turn"`);
    await queryRunner.query(`ALTER TABLE "backlog_milestones" DROP COLUMN IF EXISTS "proposed_turn"`);
    await queryRunner.query(`ALTER TABLE "backlog_milestones" DROP COLUMN IF EXISTS "work_mark"`);
  }
}
