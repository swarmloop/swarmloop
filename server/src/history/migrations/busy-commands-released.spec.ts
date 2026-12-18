import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BusyCommandsReleased1799600000000 } from './1799600000000-busy-commands-released';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-busy-commands-released-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(BusyCommandsReleased1799600000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

let counter = 0;

/** Seeds one command of a run of its own and returns the key it holds after the migration. */
async function keyAfter(state: string, result: unknown): Promise<string | null> {
  counter += 1;
  const id = `busy-${counter}`;
  await insert(old, 'runs', { id: counter, key: `busy-run-${counter}`, status: 'waiting', current_step: 'implement' });
  await insert(old, 'commands', {
    id,
    run_id: counter,
    type: 'answer',
    payload: '{}',
    idempotency_key: 'answer-part-digest',
    state,
    result: JSON.stringify(result),
  });
  const runner = old.createQueryRunner();
  try {
    await new BusyCommandsReleased1799600000000().up(runner);
  } finally {
    await runner.release();
  }
  const rows = await old.query<{ idempotency_key: string | null }[]>(
    'SELECT idempotency_key FROM commands WHERE id = ?',
    [id],
  );
  return rows[0]?.idempotency_key ?? null;
}

describe('BusyCommandsReleased1799600000000', () => {
  it('frees the key of a failed command refused as already running', async () => {
    expect(await keyAfter('failed', { error: { message: 'epic-part is already running' } })).toBeNull();
  });

  it('keeps the key of a failed command with another message', async () => {
    expect(await keyAfter('failed', { error: { message: 'the agent died' } })).toBe('answer-part-digest');
  });

  it('keeps the key of a command that succeeded', async () => {
    expect(await keyAfter('succeeded', { value: 'epic-part is already running' })).toBe('answer-part-digest');
  });
});
