import 'reflect-metadata';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { EmptyLogBodies1794900000000 } from './1794900000000-empty-log-bodies';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

async function withOldDatabase(test: (old: DataSource, root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-empty-logs-'));
  const old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(EmptyLogBodies1794900000000)),
  });
  await old.initialize();
  try {
    await mkdir(join(root, 'data'), { recursive: true });
    await test(old, root);
  } finally {
    await old.destroy();
    await rm(root, { recursive: true, force: true });
  }
}

let nextId = 0;

async function storedLog(old: DataSource, key: string, attemptId: string | null, body: string): Promise<void> {
  nextId += 1;
  await insert(old, 'runs', { id: nextId, key });
  await insert(old, 'step_stats', {
    id: nextId,
    run_id: nextId,
    step: 'implement',
    attempt_id: attemptId,
  });
  await insert(old, 'documents', { id: nextId, run_id: nextId, step_stat_id: nextId, kind: 'log', body });
}

async function migrate(old: DataSource): Promise<void> {
  const runner = old.createQueryRunner();
  try {
    await new EmptyLogBodies1794900000000().up(runner);
  } finally {
    await runner.release();
  }
}

const bodies = async (old: DataSource): Promise<string[]> =>
  (await old.query<{ body: string }[]>('SELECT body FROM documents ORDER BY id')).map((row) => row.body);

describe('EmptyLogBodies migration', () => {
  it('empties a stored log whose attempt file exists and keeps one without a file or an attempt', async () => {
    await withOldDatabase(async (old, root) => {
      await storedLog(old, 'proj-1', 'att-1', 'in the file\n');
      await storedLog(old, 'proj-2', 'att-2', 'no file\n');
      await storedLog(old, 'proj-3', null, 'no attempt\n');
      await writeFile(join(root, 'data', 'proj-1-implement-att-1-output.txt'), 'in the file\n');
      await writeFile(join(root, 'data', 'proj-3-implement-other-output.txt'), 'another visit\n');
      await migrate(old);
      expect(await bodies(old)).toEqual(['', 'no file\n', 'no attempt\n']);
    });
  });
});
