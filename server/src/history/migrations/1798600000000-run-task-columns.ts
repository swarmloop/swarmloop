import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The columns a backlog task needs on its run, with the definition each has. */
const RUN_COLUMNS: readonly [name: string, definition: string][] = [
  ['backlog_id', 'integer'],
  ['milestone_id', 'integer'],
  ['position', 'integer'],
  ['covers', `text NOT NULL DEFAULT ('[]')`],
  ['files', `text NOT NULL DEFAULT ('[]')`],
  ['proof', `text NOT NULL DEFAULT ('[]')`],
  ['manual', 'boolean NOT NULL DEFAULT (0)'],
  ['fixes_main', 'text'],
  ['made_by', 'text'],
  ['merge_ok', 'boolean NOT NULL DEFAULT (0)'],
  ['run_now', 'boolean NOT NULL DEFAULT (0)'],
  ['attachments', `text NOT NULL DEFAULT ('[]')`],
  ['attachments_owner', 'text'],
  ['task_revision', 'integer NOT NULL DEFAULT (0)'],
  ['task_status', 'text'],
  ['task_note', `text NOT NULL DEFAULT ('')`],
  ['merged', `text NOT NULL DEFAULT ('{}')`],
];

async function addColumns(
  queryRunner: QueryRunner,
  table: string,
  columns: readonly (readonly [name: string, definition: string])[],
): Promise<void> {
  const existing = (await queryRunner.query(`PRAGMA table_info("${table}")`)) as { name: string }[];
  for (const [name, definition] of columns) {
    if (!existing.some((column) => column.name === name)) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`);
    }
  }
}

/**
 * A backlog task is a run: `runs` gains the columns a task holds, `run_dependencies` holds which run waits for which,
 * and a planner turn stores the milestone that was active when it began. Every column is new and nullable or has a
 * default, so a row stored before keeps its values. A database that `synchronize` built has them once the entities name them.
 */
export class RunTaskColumns1798600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await addColumns(queryRunner, 'runs', RUN_COLUMNS);
    await addColumns(queryRunner, 'backlog_turns', [['milestone_id', 'integer']]);
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "run_dependencies" ("run_id" integer NOT NULL, "depends_on_run_id" integer NOT NULL, PRIMARY KEY ("run_id", "depends_on_run_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_run_dependencies_depends_on" ON "run_dependencies" ("depends_on_run_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "run_dependencies"`);
    await queryRunner.query(`ALTER TABLE "backlog_turns" DROP COLUMN "milestone_id"`);
    for (const [name] of [...RUN_COLUMNS].reverse()) {
      await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "${name}"`);
    }
  }
}
