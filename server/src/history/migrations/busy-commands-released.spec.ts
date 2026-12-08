import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { BusyCommandsReleased1799600000000 } from './1799600000000-busy-commands-released';
import { insert } from './migration-insert.spec-helpers';

type App = Awaited<ReturnType<typeof boot>>;

let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-busy-commands-released-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

let counter = 0;

/** Seeds one command of a run of its own and returns the key it holds after the migration. */
async function keyAfter(state: string, result: unknown): Promise<string | null> {
  const id = `busy-${(counter += 1)}`;
  const run = await save(app.get(RunRepository), `busy-run-${counter}`, 'implement', 'waiting');
  const dataSource = app.get(DataSource);
  await insert(dataSource, 'commands', {
    id,
    run_id: run.id,
    type: 'answer',
    payload: '{}',
    idempotency_key: 'answer-part-digest',
    state,
    result: JSON.stringify(result),
  });
  const runner = dataSource.createQueryRunner();
  try {
    await new BusyCommandsReleased1799600000000().up(runner);
  } finally {
    await runner.release();
  }
  const rows = await dataSource.query<{ idempotency_key: string | null }[]>(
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
