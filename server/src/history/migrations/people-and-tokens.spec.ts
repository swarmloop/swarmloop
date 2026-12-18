import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { PeopleAndTokens1796300000000 } from './1796300000000-people-and-tokens';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

describe('PeopleAndTokens migration', () => {
  let directory: string;
  let old: DataSource;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-people-tokens-'));
    old = await new DataSource({
      ...oldDatabaseOptions(directory),
      migrations: migrations.slice(0, migrations.indexOf(PeopleAndTokens1796300000000)),
    }).initialize();
  });

  afterEach(async () => {
    await old.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  it('makes each person app maker an admin and skips machine and no maker', async () => {
    const app = { app_id: '1', slug: 's', client_id: 'c', client_secret: 'x', private_key: 'k' };
    await insert(old, 'host_apps', { id: 'github', made_by: 'ann', ...app });
    await insert(old, 'host_apps', { id: 'gitlab', made_by: 'machine', ...app });
    await insert(old, 'host_apps', { id: 'gitea', made_by: null, ...app });
    const runner = old.createQueryRunner();
    try {
      await new PeopleAndTokens1796300000000().up(runner);
    } finally {
      await runner.release();
    }
    expect(await old.query('SELECT login, role FROM people')).toEqual([{ login: 'ann', role: 'admin' }]);
  });
});
