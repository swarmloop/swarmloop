import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The phases a run is noted with when nothing narrows them: a literal copy made at the time of writing. */
const ALL_PHASES = ['planning', 'implementation', 'checks', 'code-review', 'ci'];

/** What a skipped run's reason says: a literal copy of the text a skipped task has always carried. */
const SKIPPED_NOTE = 'this task was skipped';

interface TaskRow {
  id: number;
  backlog_id: number;
  milestone_id: number | null;
  slug: string;
  title: string;
  description: string;
  repositories: string;
  covers: string;
  depends: string;
  files: string;
  proof: string;
  manual: number;
  fixes_main: string | null;
  status: string;
  note: string;
  run_key: string | null;
  merged: string;
  merge_ok: number;
  run_now: number;
  made_by: string;
  position: number;
  created_at: string;
  revision: number;
  attachments: string | null;
}

/** The JSON `text` holds, or `fallback` when it holds none: a row written by an old build may have left a column empty. */
function jsonOr<T>(text: string | null, fallback: T): T {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** The project names of a run in the form its row stores them: distinct, sorted, one a line. */
function projectsText(repositories: string): string {
  const names = [...new Set(jsonOr<string[]>(repositories, []))].sort();
  return `${names.join('\n')}\n`;
}

/** The columns every moved task writes on its run. */
function taskValues(task: TaskRow): Record<string, string | number | null> {
  return {
    backlog_id: task.backlog_id,
    milestone_id: task.milestone_id,
    task_id: task.slug,
    position: task.position,
    covers: JSON.stringify(jsonOr<string[]>(task.covers, [])),
    files: JSON.stringify(jsonOr<string[]>(task.files, [])),
    proof: JSON.stringify(jsonOr<string[]>(task.proof, [])),
    manual: task.manual,
    fixes_main: task.fixes_main,
    made_by: task.made_by,
    merge_ok: task.merge_ok,
    run_now: task.run_now,
    attachments: JSON.stringify(jsonOr<unknown[]>(task.attachments, [])),
    task_revision: task.revision,
    task_status: task.status === 'merged' || task.status === 'skipped' ? task.status : null,
    task_note: task.note,
    merged: JSON.stringify(jsonOr<object>(task.merged, {})),
  };
}

/** The columns a run gets that did not exist before the task: planned while it has not started, done when it has settled. */
function newRunValues(task: TaskRow, key: string, owner: string | null): Record<string, string | number | null> {
  const settled = task.status === 'merged' || task.status === 'skipped';
  const planned = { code: 'NOT_STARTED', message: task.note, on: 'backlog' };
  const skipped = { code: 'SKIPPED', message: SKIPPED_NOTE };
  const stateReason = settled ? (task.status === 'skipped' ? skipped : null) : planned;
  return {
    key,
    status: settled ? 'done' : 'waiting',
    state: settled ? 'done' : 'waiting',
    state_reason: stateReason === null ? null : JSON.stringify(stateReason),
    merge_outcome: task.status === 'merged' ? JSON.stringify({ merged: jsonOr<object>(task.merged, {}) }) : null,
    done_at: settled ? task.created_at : null,
    current_step: settled ? 'done' : 'requirements',
    // The start claim gives a planned run its runtime.
    runtime: '',
    code_host: '',
    title: task.title,
    prompt: task.description,
    projects: projectsText(task.repositories),
    started_by: owner,
    created_at: task.created_at,
    updated_at: task.created_at,
    attachments_owner: settled ? null : `backlog-task-${task.id}`,
  };
}

async function insertRow(
  queryRunner: QueryRunner,
  table: string,
  values: Record<string, string | number | null>,
): Promise<number> {
  const names = Object.keys(values);
  await queryRunner.query(
    `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    names.map((name) => values[name]),
  );
  const [{ id }] = (await queryRunner.query('SELECT last_insert_rowid() AS id')) as { id: number }[];
  return id;
}

async function updateRow(
  queryRunner: QueryRunner,
  id: number,
  values: Record<string, string | number | null>,
): Promise<void> {
  const names = Object.keys(values);
  await queryRunner.query(`UPDATE "runs" SET ${names.map((name) => `"${name}" = ?`).join(', ')} WHERE "id" = ?`, [
    ...names.map((name) => values[name]),
    id,
  ]);
}

/** The key of the run a task becomes: its own `<slug>-<base36 of its time>`, with its id added when that key is taken. */
async function freeKey(queryRunner: QueryRunner, task: TaskRow): Promise<string> {
  const key = `${task.slug}-${Date.parse(task.created_at).toString(36)}`;
  const taken = (await queryRunner.query('SELECT 1 FROM "runs" WHERE "key" = ?', [key])) as unknown[];
  return taken.length === 0 ? key : `${key}-${task.id}`;
}

/** Fills the run a task already has, or inserts the run the task becomes. Returns the run's id. */
async function moveTask(queryRunner: QueryRunner, task: TaskRow, owners: Map<number, string>): Promise<number> {
  const runs = (
    task.run_key === null ? [] : await queryRunner.query('SELECT "id" FROM "runs" WHERE "key" = ?', [task.run_key])
  ) as { id: number }[];
  if (runs.length > 0) {
    // The run keeps its own title: research or the person named it.
    await updateRow(queryRunner, runs[0].id, taskValues(task));
    await queryRunner.query('UPDATE "runs" SET "title" = ? WHERE "id" = ? AND ("title" IS NULL OR "title" = \'\')', [
      task.title,
      runs[0].id,
    ]);
    return runs[0].id;
  }
  const id = await insertRow(queryRunner, 'runs', {
    ...taskValues(task),
    ...newRunValues(task, await freeKey(queryRunner, task), owners.get(task.backlog_id) ?? null),
  });
  await insertRow(queryRunner, 'flows', {
    run_id: id,
    phases: JSON.stringify(ALL_PHASES),
    from_step: null,
    cause: null,
    created_at: task.created_at,
  });
  return id;
}

/**
 * A backlog task is a run: every row of `backlog_tasks` is copied into `runs`, and what a task depends on becomes rows
 * of `run_dependencies`. A task with a `run_key` fills the backlog fields of that run; one without becomes a planned
 * run that holds its files under `backlog-task-<id>`, or a done run when the task is merged or skipped. A dependency on
 * a requirement is no run: it is kept in `depends_refs`. This migration never drops `backlog_tasks`: the table stays
 * for one release, so a rollback finds it, and the backlog item `drop-backlog-tasks` drops it after.
 */
export class BacklogTasksIntoRuns1798800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((column) => column.name === 'depends_refs')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "depends_refs" text NOT NULL DEFAULT ('[]')`);
    }
    const tables = (await queryRunner.query(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backlog_tasks'`,
    )) as unknown[];
    if (tables.length === 0) return;
    const tasks = (await queryRunner.query('SELECT * FROM "backlog_tasks" ORDER BY "id"')) as TaskRow[];
    const backlogs = (await queryRunner.query('SELECT "id", "owner" FROM "backlogs"')) as {
      id: number;
      owner: string;
    }[];
    const owners = new Map(backlogs.map((backlog) => [backlog.id, backlog.owner]));
    const runOf = new Map<string, number>();
    for (const task of tasks) runOf.set(`${task.backlog_id}:${task.slug}`, await moveTask(queryRunner, task, owners));
    for (const task of tasks) {
      const runId = runOf.get(`${task.backlog_id}:${task.slug}`) as number;
      const ids = [...new Set(jsonOr<string[]>(task.depends, []))];
      const targets = ids.flatMap((id) => runOf.get(`${task.backlog_id}:${id}`) ?? []).filter((id) => id !== runId);
      const refs = ids.filter((id) => !runOf.has(`${task.backlog_id}:${id}`));
      for (const target of new Set(targets)) {
        await queryRunner.query(
          'INSERT OR IGNORE INTO "run_dependencies" ("run_id", "depends_on_run_id") VALUES (?, ?)',
          [runId, target],
        );
      }
      await queryRunner.query('UPDATE "runs" SET "depends_refs" = ? WHERE "id" = ?', [JSON.stringify(refs), runId]);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "depends_refs"`);
  }
}
