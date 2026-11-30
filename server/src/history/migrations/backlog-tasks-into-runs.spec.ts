import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { BacklogTasksIntoRuns1798800000000 } from './1798800000000-backlog-tasks-into-runs';
import { insert, type Row } from './migration-insert.spec-helpers';

const CREATED = '2026-11-20T10:00:00.000Z';
const REFS = [{ id: 'f'.repeat(32), name: 'mockup.png', size: 3 }];

/** A database as the build before this one left it: backlog_tasks with its rows and the runs table with the task columns. */
async function oldDatabase(): Promise<DataSource> {
  const dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
  await dataSource.query(
    `CREATE TABLE "backlogs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "owner" text NOT NULL)`,
  );
  await dataSource.query(
    `CREATE TABLE "backlog_tasks" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer NOT NULL, "milestone_id" integer, "slug" text NOT NULL, "title" text NOT NULL, "description" text NOT NULL, "repositories" text NOT NULL, "covers" text NOT NULL, "depends" text NOT NULL, "files" text NOT NULL, "proof" text NOT NULL, "manual" boolean NOT NULL DEFAULT (0), "fixes_main" text, "status" text NOT NULL, "note" text NOT NULL DEFAULT (''), "run_key" text, "merged" text NOT NULL, "merge_ok" boolean NOT NULL DEFAULT (0), "run_now" boolean NOT NULL DEFAULT (0), "made_by" text NOT NULL, "position" integer NOT NULL, "created_at" text NOT NULL, "revision" integer NOT NULL DEFAULT (0), "attachments" text NOT NULL DEFAULT ('[]'))`,
  );
  await dataSource.query(
    `CREATE TABLE "runs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "key" text NOT NULL UNIQUE, "status" text NOT NULL, "current_step" text NOT NULL, "runtime" text NOT NULL, "code_host" text NOT NULL, "state" text, "state_reason" text, "merge_outcome" text, "done_at" text, "title" text, "prompt" text, "projects" text, "started_by" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "backlog_id" integer, "milestone_id" integer, "position" integer, "task_id" text, "covers" text NOT NULL DEFAULT ('[]'), "files" text NOT NULL DEFAULT ('[]'), "proof" text NOT NULL DEFAULT ('[]'), "manual" boolean NOT NULL DEFAULT (0), "fixes_main" text, "made_by" text, "merge_ok" boolean NOT NULL DEFAULT (0), "run_now" boolean NOT NULL DEFAULT (0), "attachments" text NOT NULL DEFAULT ('[]'), "attachments_owner" text, "task_revision" integer NOT NULL DEFAULT (0), "task_status" text, "task_note" text NOT NULL DEFAULT (''), "merged" text NOT NULL DEFAULT ('{}'))`,
  );
  await dataSource.query(
    `CREATE TABLE "run_dependencies" ("run_id" integer NOT NULL, "depends_on_run_id" integer NOT NULL, PRIMARY KEY ("run_id", "depends_on_run_id"))`,
  );
  await dataSource.query(
    `CREATE TABLE "flows" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "run_id" integer NOT NULL, "phases" text NOT NULL, "from_step" text, "cause" text, "created_at" text NOT NULL)`,
  );
  return dataSource;
}

const task = (slug: string, extra: Row = {}): Row => ({
  backlog_id: 1,
  milestone_id: 7,
  slug,
  title: `Task ${slug}`,
  description: `Do ${slug}`,
  repositories: '["web","server"]',
  covers: '["M1.R1"]',
  depends: '[]',
  files: '["a.ts"]',
  proof: '["a.spec.ts"]',
  manual: 1,
  fixes_main: 'web',
  status: 'waiting',
  note: '',
  merged: '{}',
  merge_ok: 1,
  run_now: 1,
  made_by: 'planner',
  position: 4,
  created_at: CREATED,
  revision: 3,
  attachments: JSON.stringify(REFS),
  ...extra,
});

async function migrate(dataSource: DataSource): Promise<void> {
  const runner = dataSource.createQueryRunner();
  try {
    await new BacklogTasksIntoRuns1798800000000().up(runner);
  } finally {
    await runner.release();
  }
}

describe('BacklogTasksIntoRuns1798800000000', () => {
  let dataSource: DataSource;
  const run = async (key: string) => (await dataSource.query('SELECT * FROM runs WHERE key = ?', [key]))[0];

  beforeEach(async () => {
    dataSource = await oldDatabase();
    await insert(dataSource, 'backlogs', { owner: 'ada' });
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('fills the run of a task that has one, keeps the title the run has, and loses no field', async () => {
    await insert(dataSource, 'runs', {
      key: 'a-1',
      title: 'Researched title',
      prompt: 'Do a',
      state: 'working',
      status: 'running',
    });
    await insert(dataSource, 'backlog_tasks', task('a', { run_key: 'a-1', status: 'running', note: 'on it' }));

    await migrate(dataSource);

    expect(await run('a-1')).toMatchObject({
      title: 'Researched title',
      backlog_id: 1,
      milestone_id: 7,
      task_id: 'a',
      position: 4,
      covers: '["M1.R1"]',
      files: '["a.ts"]',
      proof: '["a.spec.ts"]',
      manual: 1,
      fixes_main: 'web',
      made_by: 'planner',
      merge_ok: 1,
      run_now: 1,
      attachments: JSON.stringify(REFS),
      attachments_owner: null,
      task_revision: 3,
      task_status: null,
      task_note: 'on it',
      merged: '{}',
      state: 'working',
    });
    expect(await dataSource.query('SELECT COUNT(*) AS n FROM runs')).toEqual([{ n: 1 }]);
  });

  it('gives a task with no run a planned run that holds its files under the old owner key', async () => {
    await insert(dataSource, 'backlog_tasks', task('a', { status: 'running', run_key: 'a-1' }));
    await insert(
      dataSource,
      'backlog_tasks',
      task('b', { depends: '["a","M1.R2"]', note: 'waiting for a', revision: 2 }),
    );

    await migrate(dataSource);

    const planned = await run(`b-${Date.parse(CREATED).toString(36)}`);
    expect(planned).toMatchObject({
      status: 'waiting',
      state: 'waiting',
      current_step: 'requirements',
      title: 'Task b',
      prompt: 'Do b',
      projects: 'server\nweb\n',
      started_by: 'ada',
      attachments_owner: 'backlog-task-2',
      attachments: JSON.stringify(REFS),
      task_revision: 2,
      task_id: 'b',
      depends_refs: '["M1.R2"]',
    });
    expect(JSON.parse(planned.state_reason)).toEqual({ code: 'NOT_STARTED', message: 'waiting for a', on: 'backlog' });
    expect(await dataSource.query('SELECT phases FROM flows WHERE run_id = ?', [planned.id])).toEqual([
      { phases: '["planning","implementation","checks","code-review","ci"]' },
    ]);
  });

  it('turns what a task depends on into run_dependencies and keeps a requirement it depends on', async () => {
    await insert(dataSource, 'backlog_tasks', task('a'));
    await insert(dataSource, 'backlog_tasks', task('b', { depends: '["a","M1.R1","gone"]' }));

    await migrate(dataSource);

    const [a] = await dataSource.query(`SELECT id FROM runs WHERE task_id = 'a'`);
    const [b] = await dataSource.query(`SELECT id, depends_refs FROM runs WHERE task_id = 'b'`);
    expect(await dataSource.query('SELECT run_id, depends_on_run_id FROM run_dependencies')).toEqual([
      { run_id: b.id, depends_on_run_id: a.id },
    ]);
    expect(JSON.parse(b.depends_refs)).toEqual(['M1.R1', 'gone']);
  });

  it('gives a merged or skipped task with no run a done run', async () => {
    await insert(dataSource, 'backlog_tasks', task('m', { status: 'merged', merged: '{"web":"abc"}' }));
    await insert(dataSource, 'backlog_tasks', task('s', { status: 'skipped' }));

    await migrate(dataSource);

    const merged = await dataSource.query(`SELECT * FROM runs WHERE task_id = 'm'`);
    expect(merged[0]).toMatchObject({ status: 'done', state: 'done', task_status: 'merged', attachments_owner: null });
    expect(JSON.parse(merged[0].merge_outcome)).toEqual({ merged: { web: 'abc' } });
    const skipped = await dataSource.query(`SELECT * FROM runs WHERE task_id = 's'`);
    expect(skipped[0]).toMatchObject({ status: 'done', state: 'done', task_status: 'skipped' });
    expect(JSON.parse(skipped[0].state_reason)).toMatchObject({ code: 'SKIPPED' });
  });

  it('gives two tasks that would take the same key distinct runs, and never drops backlog_tasks', async () => {
    await insert(dataSource, 'backlogs', { owner: 'bob' });
    await insert(dataSource, 'backlog_tasks', task('same'));
    await insert(dataSource, 'backlog_tasks', task('same', { backlog_id: 2 }));

    await migrate(dataSource);

    const keys = await dataSource.query<{ key: string; started_by: string }[]>(
      'SELECT key, started_by FROM runs ORDER BY id',
    );
    expect(new Set(keys.map((row) => row.key)).size).toBe(2);
    expect(keys.map((row) => row.started_by)).toEqual(['ada', 'bob']);
    expect(await dataSource.query('SELECT COUNT(*) AS n FROM backlog_tasks')).toEqual([{ n: 2 }]);
  });

  it('copes with a table that holds a column an old build left empty', async () => {
    await insert(dataSource, 'backlog_tasks', task('odd', { depends: '', covers: '', merged: '' }));

    await migrate(dataSource);

    expect(await dataSource.query(`SELECT covers, merged, depends_refs FROM runs WHERE task_id = 'odd'`)).toEqual([
      { covers: '[]', merged: '{}', depends_refs: '[]' },
    ]);
  });
});
