import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { DocumentAuthor1799200000000 } from './1799200000000-document-author';
import { insert } from './migration-insert.spec-helpers';

describe('DocumentAuthor1799200000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    await dataSource.query(
      `CREATE TABLE "documents" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "kind" varchar NOT NULL, "body" text NOT NULL, "path" varchar NOT NULL)`,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  async function migrate(): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      await new DocumentAuthor1799200000000().up(runner);
    } finally {
      await runner.release();
    }
  }

  const read = () => dataSource.query('SELECT kind, path, author FROM documents ORDER BY id');

  it('moves the author of an instruction from path to the new field and leaves other documents untouched', async () => {
    await insert(dataSource, 'documents', { kind: 'instructions:plan', body: 'Use tabs.', path: 'person' });
    await insert(dataSource, 'documents', { kind: 'instructions:implement', body: 'No emoji.', path: '' });
    await insert(dataSource, 'documents', { kind: 'plan', body: 'x', path: 'plan.md' });
    await insert(dataSource, 'documents', { kind: 'requirements', body: 'y', path: '' });

    await migrate();

    expect(await read()).toEqual([
      { kind: 'instructions:plan', path: '', author: 'person' },
      { kind: 'instructions:implement', path: '', author: null },
      { kind: 'plan', path: 'plan.md', author: null },
      { kind: 'requirements', path: '', author: null },
    ]);
  });

  it('changes nothing on a second run', async () => {
    await insert(dataSource, 'documents', { kind: 'instructions:plan', body: 'Use tabs.', path: 'planner' });

    await migrate();
    await migrate();

    expect(await read()).toEqual([{ kind: 'instructions:plan', path: '', author: 'planner' }]);
  });
});
