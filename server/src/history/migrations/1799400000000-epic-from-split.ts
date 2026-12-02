import type { MigrationInterface, QueryRunner } from 'typeorm';

interface Candidate {
  id: number;
  updated_at: string;
}

interface Stored {
  body: string;
  created_at: string;
}

/** True when the stored subtask list is a JSON array with at least one entry. */
function holdsTasks(body: string | undefined): boolean {
  if (!body) return false;
  try {
    const tasks: unknown = JSON.parse(body);
    return Array.isArray(tasks) && tasks.length > 0;
  } catch {
    return false;
  }
}

/**
 * An epic is a run whose plan split, marked by `epic_at`; the old `split` column said only what a run may do. A run
 * with no parent that has a subtask run, or whose latest stored subtask list holds a task, is an epic: it gets the time
 * of that list, or its own last change when no list is stored. A run that already has the mark keeps it, a subtask and
 * every other run stays as it was, and the `split` column is never read, so a second run changes nothing.
 */
export class EpicFromSplit1799400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const runs = (await queryRunner.query(
      'SELECT id, updated_at FROM runs WHERE parent_run_id IS NULL AND epic_at IS NULL',
    )) as Candidate[];
    for (const run of runs) {
      const children = (await queryRunner.query('SELECT id FROM runs WHERE parent_run_id = ? LIMIT 1', [
        run.id,
      ])) as unknown[];
      const stored = (await queryRunner.query(
        `SELECT body, created_at FROM documents WHERE run_id = ? AND kind = 'subtasks' ORDER BY id DESC LIMIT 1`,
        [run.id],
      )) as Stored[];
      if (children.length === 0 && !holdsTasks(stored[0]?.body)) continue;
      await queryRunner.query('UPDATE runs SET epic_at = ? WHERE id = ?', [
        stored[0]?.created_at ?? run.updated_at,
        run.id,
      ]);
    }
  }

  async down(): Promise<void> {
    // A mark this set cannot be told apart from one a plan wrote, so nothing is moved back.
  }
}
