import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { EpicFromSplit1799400000000 } from './1799400000000-epic-from-split';
import { insert } from './migration-insert.spec-helpers';

type App = Awaited<ReturnType<typeof boot>>;

let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-epic-from-split-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

async function migrate(): Promise<void> {
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await new EpicFromSplit1799400000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** Seeds a run with no parent and no subtask list. */
const seed = (key: string) => save(app.get(RunRepository), key, 'implement', 'waiting');

/** Stores a subtask list for a run, made at `at`. */
const store = (runId: number, body: string, at: string) =>
  insert(app.get(DataSource), 'documents', {
    run_id: runId,
    kind: 'subtasks',
    attempt: 1,
    body,
    path: 'subtasks.json',
    created_at: at,
  });

const epicAt = async (key: string): Promise<string | null> => (await app.get(RunRepository).findRun(key))!.epicAt;

describe('EpicFromSplit1799400000000', () => {
  it('marks a run that has a subtask run with the time of its last change', async () => {
    const parent = await seed('parent');
    await app.get(RunRepository).openSubtask('parent-t1', parent.id, 't1', null, null);

    await migrate();

    expect(await epicAt('parent')).toBe(parent.updatedAt);
    expect(await epicAt('parent-t1')).toBeNull();
  });

  it('marks a run whose latest stored subtask list holds a task with the time of that list', async () => {
    const run = await seed('listed');
    await store(run.id, '[]', '2026-01-01T00:00:00.000Z');
    await store(run.id, '[{"id":"a","title":"A"}]', '2026-01-02T00:00:00.000Z');

    await migrate();

    expect(await epicAt('listed')).toBe('2026-01-02T00:00:00.000Z');
  });

  it('leaves a run with an empty list, an unreadable list or only the old split column unmarked', async () => {
    const empty = await seed('empty');
    await store(empty.id, '[]', '2026-01-01T00:00:00.000Z');
    const broken = await seed('broken');
    await store(broken.id, 'not json', '2026-01-01T00:00:00.000Z');
    const flagged = await seed('flagged');
    await app.get(DataSource).query('UPDATE runs SET split = 1 WHERE id = ?', [flagged.id]);
    const earlier = await seed('emptied');
    await store(earlier.id, '[{"id":"a"}]', '2026-01-01T00:00:00.000Z');
    await store(earlier.id, '[]', '2026-01-02T00:00:00.000Z');

    await migrate();

    for (const key of ['empty', 'broken', 'flagged', 'emptied']) expect(await epicAt(key)).toBeNull();
  });

  it('keeps a mark a plan wrote and never marks a subtask', async () => {
    const marked = await seed('marked');
    await app.get(RunRepository).change('marked', (row) => {
      row.epicAt = '2026-02-02T00:00:00.000Z';
    });
    await store(marked.id, '[{"id":"a"}]', '2026-03-03T00:00:00.000Z');
    const parent = await seed('holder');
    const child = await app.get(RunRepository).openSubtask('holder-t1', parent.id, 't1', null, null);
    await store(child.id, '[{"id":"a"}]', '2026-03-03T00:00:00.000Z');

    await migrate();
    await migrate();

    expect(await epicAt('marked')).toBe('2026-02-02T00:00:00.000Z');
    expect(await epicAt('holder-t1')).toBeNull();
  });
});
