import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { RebaseCounter1799300000000 } from './1799300000000-rebase-counter';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-rebase-counter-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(RebaseCounter1799300000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

async function migrate(): Promise<void> {
  const runner = old.createQueryRunner();
  try {
    await new RebaseCounter1799300000000().up(runner);
  } finally {
    await runner.release();
  }
}

let runs = 0;

/** Seeds one loop row for a run of its own and returns the run's id. */
async function seed(key: string, counter: string, reason: string, detail: string | null = null): Promise<number> {
  runs += 1;
  await insert(old, 'runs', { id: runs, key, status: 'done', current_step: 'pipeline' });
  await insert(old, 'loop_events', { run_id: runs, counter, attempt: 1, reason, detail });
  return runs;
}

const counterOf = async (runId: number): Promise<string[]> =>
  (await old.query<{ counter: string }[]>('SELECT counter FROM loop_events WHERE run_id = ?', [runId])).map(
    (row) => row.counter,
  );

describe('RebaseCounter1799300000000', () => {
  it('gives an older automatic rebase the rebase counter and leaves a real CI return and a checks return as they were', async () => {
    const rebase = await seed('rebase-old', 'pipeline', 'merge conflict: automatic rebase');
    const ci = await seed('ci-return', 'pipeline', 'repo build', '{"ciOnly":false,"jobs":["build"]}');
    const noCheck = await seed('ci-no-check', 'pipeline', 'CI job deploy failed; no check covers it');
    const checks = await seed('checks-return', 'checks', 'merge conflict: automatic rebase');

    await migrate();

    expect(await counterOf(rebase)).toEqual(['rebase']);
    expect(await counterOf(ci)).toEqual(['pipeline']);
    expect(await counterOf(noCheck)).toEqual(['pipeline']);
    expect(await counterOf(checks)).toEqual(['checks']);
  });

  it('changes nothing more when it runs twice', async () => {
    const rebase = await seed('rebase-twice', 'pipeline', 'merge conflict: automatic rebase');
    await migrate();
    await migrate();
    expect(await counterOf(rebase)).toEqual(['rebase']);
  });
});
