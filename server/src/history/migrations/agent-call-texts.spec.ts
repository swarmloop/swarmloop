import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { GuardedDataSource } from '../database/guarded-data-source';
import { historyDatabaseOptions } from '../history.module';
import { AgentCallTexts1799700000000 } from './1799700000000-agent-call-texts';
import { migrations } from './index';
import { insert } from './migration-insert.spec-helpers';

async function call(old: DataSource, values: Record<string, string | number>): Promise<number> {
  await insert(old, 'agent_exchanges', { step_stat_id: 1, model: 'opus', ...values });
  const [row] = await old.query<{ id: number }[]>('SELECT MAX(id) AS id FROM agent_exchanges');
  return row.id;
}

async function seedOldDatabase(directory: string): Promise<Record<string, number>> {
  const old = new DataSource({
    ...historyDatabaseOptions(directory),
    migrations: migrations.slice(0, migrations.indexOf(AgentCallTexts1799700000000)),
  });
  await old.initialize();
  try {
    const ids = {
      first: await call(old, { request_text: 'first prompt', response_text: 'first answer', own_usd: 1.5 }),
      followUp: await call(old, { request_text: 'follow-up prompt', response_text: 'final answer', own_usd: 0.5 }),
      refused: await call(old, { request_text: 'refused prompt', response_text: '' }),
      helper: await call(old, { kind: 'helper', request_text: '', response_text: '' }),
      cost: await call(old, { request_text: '', response_text: '', own_usd: 2 }),
    };
    return ids;
  } finally {
    await old.destroy();
  }
}

describe('AgentCallTexts migration', () => {
  let directory: string;
  let dataSource: DataSource;
  let ids: Record<string, number>;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-agent-call-texts-'));
    ids = await seedOldDatabase(directory);
    dataSource = await new GuardedDataSource(historyDatabaseOptions(directory)).initialize();
  });

  afterEach(async () => {
    await dataSource.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  it('keeps every prompt and answer under the id of its call', async () => {
    const texts = await dataSource.query<{ id: number; request_text: string; response_text: string }[]>(
      'SELECT id, request_text, response_text FROM agent_exchange_texts ORDER BY id',
    );

    expect(texts).toEqual([
      { id: ids.first, request_text: 'first prompt', response_text: 'first answer' },
      { id: ids.followUp, request_text: 'follow-up prompt', response_text: 'final answer' },
      { id: ids.refused, request_text: 'refused prompt', response_text: '' },
    ]);
  });

  it('gives no texts row to a call with neither a prompt nor an answer', async () => {
    const rows = await dataSource.query<{ id: number }[]>('SELECT id FROM agent_exchange_texts WHERE id IN (?, ?)', [
      ids.helper,
      ids.cost,
    ]);

    expect(rows).toEqual([]);
  });

  it('keeps every row of the log and takes the two text columns out of it', async () => {
    const rows = await dataSource.query<{ id: number; own_usd: number }[]>(
      'SELECT id, own_usd FROM agent_exchanges ORDER BY id',
    );
    const columns = await dataSource.query<{ name: string }[]>('PRAGMA table_info("agent_exchanges")');

    expect(rows.map((row) => row.id)).toEqual(Object.values(ids));
    expect(rows.map((row) => row.own_usd)).toEqual([1.5, 0.5, 0, 0, 2]);
    expect(columns.map((column) => column.name)).not.toContain('request_text');
    expect(columns.map((column) => column.name)).not.toContain('response_text');
  });

  it('says it deletes data, so the server compacts the database once after it', () => {
    expect(new AgentCallTexts1799700000000().deletesData).toBe(true);
  });

  it('runs again on a database that has no old columns and changes nothing', async () => {
    await new AgentCallTexts1799700000000().up(dataSource.createQueryRunner());

    const [count] = await dataSource.query<{ count: number }[]>('SELECT COUNT(*) AS count FROM agent_exchange_texts');
    expect(count.count).toBe(3);
  });
});
