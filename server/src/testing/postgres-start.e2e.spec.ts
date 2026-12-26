import 'reflect-metadata';
import { existsSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import '../history/entities';
import { removeCopyRoot } from './git-fixture';
import { closeMigratedDatabase } from './migrated-database.spec-helpers';
import { emptyDatabase } from './postgres-database.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

describe('the server starts on an empty PostgreSQL database, with its migrations run by the start', () => {
  let root: string;
  let app: TestApp | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'swarmloop-postgres-start-'));
  });

  afterEach(async () => {
    await app?.close();
    app = null;
    await closeMigratedDatabase(root);
    await removeCopyRoot(root);
  });

  it('starts with no SQLite file and answers GET /overview', async () => {
    app = await createTestApp({ root, database: await emptyDatabase() });

    const answer = await fetch(`${app.url}/overview`, { headers: app.auth });

    expect(answer.status).toBe(200);
    expect(existsSync(join(root, 'data', 'swarmloop.sqlite'))).toBe(false);
  });
});
