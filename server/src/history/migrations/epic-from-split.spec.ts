import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { EpicFromSplit1799400000000 } from './1799400000000-epic-from-split';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-epic-from-split-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(EpicFromSplit1799400000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

const UPDATED = '2026-01-05T00:00:00.000Z';
let ids = 0;

async function migrate(): Promise<void> {
  const runner = old.createQueryRunner();
  try {
    await new EpicFromSplit1799400000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** Seeds a run with no parent and no subtask list. */
async function seed(key: string, values: Record<string, string | number> = {}): Promise<number> {
  ids += 1;
  await insert(old, 'runs', {
    id: ids,
    key,
    status: 'waiting',
    current_step: 'implement',
    updated_at: UPDATED,
    ...values,
  });
  return ids;
}

/** Stores a subtask list for a run, made at `at`. */
const store = (runId: number, body: string, at: string) =>
  insert(old, 'documents', {
    run_id: runId,
    kind: 'subtasks',
    attempt: 1,
    body,
    path: 'subtasks.json',
    created_at: at,
  });

const epicAt = async (key: string): Promise<string | null> =>
  (await old.query<{ epic_at: string | null }[]>('SELECT epic_at FROM runs WHERE key = ?', [key]))[0].epic_at;

describe('EpicFromSplit1799400000000', () => {
  it('marks a run that has a subtask run with the time of its last change', async () => {
    const parent = await seed('parent');
    await seed('parent-t1', { parent_run_id: parent, task_id: 't1' });

    await migrate();

    expect(await epicAt('parent')).toBe(UPDATED);
    expect(await epicAt('parent-t1')).toBeNull();
  });

  it('marks a run whose latest stored subtask list holds a task with the time of that list', async () => {
    const run = await seed('listed');
    await store(run, '[]', '2026-01-01T00:00:00.000Z');
    await store(run, '[{"id":"a","title":"A"}]', '2026-01-02T00:00:00.000Z');

    await migrate();

    expect(await epicAt('listed')).toBe('2026-01-02T00:00:00.000Z');
  });

  it('leaves a run with an empty list, an unreadable list or only the old split column unmarked', async () => {
    const empty = await seed('empty');
    await store(empty, '[]', '2026-01-01T00:00:00.000Z');
    const broken = await seed('broken');
    await store(broken, 'not json', '2026-01-01T00:00:00.000Z');
    await seed('flagged', { split: 1 });
    const earlier = await seed('emptied');
    await store(earlier, '[{"id":"a"}]', '2026-01-01T00:00:00.000Z');
    await store(earlier, '[]', '2026-01-02T00:00:00.000Z');

    await migrate();

    for (const key of ['empty', 'broken', 'flagged', 'emptied']) expect(await epicAt(key)).toBeNull();
  });

  it('keeps a mark a plan wrote and never marks a subtask', async () => {
    const marked = await seed('marked', { epic_at: '2026-02-02T00:00:00.000Z' });
    await store(marked, '[{"id":"a"}]', '2026-03-03T00:00:00.000Z');
    const parent = await seed('holder');
    const child = await seed('holder-t1', { parent_run_id: parent, task_id: 't1' });
    await store(child, '[{"id":"a"}]', '2026-03-03T00:00:00.000Z');

    await migrate();
    await migrate();

    expect(await epicAt('marked')).toBe('2026-02-02T00:00:00.000Z');
    expect(await epicAt('holder-t1')).toBeNull();
  });
});
