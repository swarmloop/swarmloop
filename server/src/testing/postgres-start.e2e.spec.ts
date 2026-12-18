import 'reflect-metadata';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource, getMetadataArgsStorage } from 'typeorm';
import '../history/entities';
import { removeCopyRoot } from './git-fixture';
import { ServerSettingRepository } from '../history/accounts/server-setting.repository';
import { tableNames } from './database-text.spec-helpers';
import { closeMigratedDatabase } from './migrated-database.spec-helpers';
import { emptyDatabase } from './postgres-database.spec-helpers';
import { sqliteMigrationOptions } from '../history/migrations/sqlite-options';
import { oldInstall } from './sqlite-install.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const SESSION = JSON.stringify({ chatId: 'legacy-chat', runtime: 'claude', model: 'opus', resumed: false });
/** Tables the run-files pass writes besides the move. */
const SIGNED_IN_BY_THE_APP = ['people', 'personal_tokens'];
const WRITTEN_BY_THE_PASS = ['agent_steps', 'step_event_outputs', 'server_settings'];

/** The generated rows hold text where a reader expects JSON: those columns are emptied, rows and every other column stay. */
async function blankJsonColumns(file: string): Promise<Record<string, number>> {
  const storage = getMetadataArgsStorage();
  const old = await new DataSource(sqliteMigrationOptions(file)).initialize();
  try {
    for (const column of storage.columns.filter(
      (item) => item.options.type === 'simple-json' && item.options.nullable,
    )) {
      const table = storage.tables.find((item) => item.target === column.target)?.name;
      if (!table) continue;
      await old.query(`UPDATE "${table}" SET "${column.options.name ?? column.propertyName}" = NULL`);
    }
    await old.query(`UPDATE backlogs SET repositories = '[]'`);
    await old.query(`UPDATE runs SET state = 'waiting', status = 'waiting', task_status = NULL`);
    // Sealed secrets cannot be generated text: the apps and connections of the old install are left out.
    for (const table of ['host_apps', 'connections', 'integration_secrets']) await old.query(`DELETE FROM "${table}"`);
    const counts: Record<string, number> = {};
    const tables = await old.query<{ name: string }[]>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('migrations', 'sqlite_sequence')`,
    );
    for (const { name } of tables) {
      const [{ count }] = await old.query<{ count: number }[]>(`SELECT COUNT(*) AS count FROM "${name}"`);
      counts[name] = count;
    }
    return counts;
  } finally {
    await old.destroy();
  }
}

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

  it('moves an old install: every table counted the same, the run page answers, the old session is stored, the file is untouched', async () => {
    const install = await oldInstall(root);
    const key = String(install.rows.runs[0].key);
    const counts = await blankJsonColumns(install.file);
    writeFileSync(join(root, 'data', `${key}-plan-session.json`), SESSION);
    const before = readFileSync(install.file);

    app = await createTestApp({ root, database: await emptyDatabase() });

    const data = app.app.get(DataSource);
    for (const table of (await tableNames(data)).filter((name) => name in counts)) {
      if (WRITTEN_BY_THE_PASS.includes(table)) continue;
      const [{ count }] = await data.query<{ count: number }[]>(`SELECT COUNT(*) AS count FROM "${table}"`);
      // The test app's admin and token are imported on the start, besides the rows of the file.
      if (SIGNED_IN_BY_THE_APP.includes(table)) expect(Number(count)).toBeGreaterThanOrEqual(counts[table]);
      else expect([table, Number(count)]).toEqual([table, counts[table]]);
    }
    expect((await fetch(`${app.url}/runs/${key}`, { headers: app.auth })).status).toBe(200);
    const [stored] = await data.query<{ count: number }[]>(
      `SELECT COUNT(*) AS count FROM agent_steps WHERE chat_id = 'legacy-chat'`,
    );
    expect(Number(stored.count)).toBeGreaterThan(0);
    expect(await app.app.get(ServerSettingRepository).get('runFilesUpgrade')).not.toBeNull();
    expect(readFileSync(install.file).equals(before)).toBe(true);
  });
});
