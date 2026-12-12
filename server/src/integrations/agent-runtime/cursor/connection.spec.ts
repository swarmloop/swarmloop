import { DataSource } from 'typeorm';
import { call, start, type Started } from '../../../auth/connections/connection-catalog.spec-helpers';
import { StoredModels } from '../../../agent/models/stored-models';
import { runtimeFor } from '../agent-runtime.registry';
import type { CursorRuntime } from './cursor.runtime';

const KEY = 'crsr-key-1234';
const LIST = 'grok-4.7 - Grok 4.7\ncomposer-2 - Composer 2\n';

describe('the Cursor connection', () => {
  let started: Started;
  const cursor = () => runtimeFor('cursor') as CursorRuntime;
  const put = () => call(`${started.url}/cursor`, 'alice', 'PUT', { fields: { CURSOR_API_KEY: KEY } });
  const rows = () => started.app.get(DataSource).query<Record<string, unknown>[]>('SELECT * FROM integration_secrets');
  const stored = () => started.app.get(StoredModels).modelList('cursor');

  afterEach(async () => {
    cursor().setModelIds([]);
    await started.close();
  });

  it('stores a key whose model list came back, and stores the list in the table for the Settings menu', async () => {
    started = await start({}, undefined, LIST);
    const response = await put();
    expect(await response.json()).toMatchObject({ id: 'cursor', status: 'connected', last4: '1234' });
    expect(await rows()).toMatchObject([{ connection: 'cursor' }]);
    expect(await stored()).toContain('composer-2');
    expect(cursor().listLoaded()).toBe(true);
  });

  it('hands the list to the runtime at once, so agents that name a level can be checked without a restart', async () => {
    started = await start({}, undefined, LIST);
    expect(cursor().listLoaded()).toBe(false);
    await put();
    expect(cursor().listLoaded()).toBe(true);
  });

  it('refuses a key when the list is empty, and stores nothing', async () => {
    started = await start({}, undefined, '');
    const response = await put();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: 'Cursor listed no models' });
    expect(await rows()).toEqual([]);
    expect(await stored()).toBe('');
  });
});
