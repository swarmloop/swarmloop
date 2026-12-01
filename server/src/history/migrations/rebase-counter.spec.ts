import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { REBASE_COUNTER } from '../visits/loop-detail';
import { RebaseCounter1799300000000 } from './1799300000000-rebase-counter';
import { insert } from './migration-insert.spec-helpers';

type App = Awaited<ReturnType<typeof boot>>;

let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-rebase-counter-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

async function migrate(): Promise<void> {
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await new RebaseCounter1799300000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** Seeds one loop row for a run of its own and returns the run's id. */
async function seed(key: string, counter: string, reason: string, detail: string | null = null): Promise<number> {
  const run = await save(app.get(RunRepository), key, 'pipeline', 'done');
  await insert(app.get(DataSource), 'loop_events', { run_id: run.id, counter, attempt: 1, reason, detail });
  return run.id;
}

const counterOf = async (runId: number): Promise<string[]> =>
  (
    await app.get(DataSource).query<{ counter: string }[]>('SELECT counter FROM loop_events WHERE run_id = ?', [runId])
  ).map((row) => row.counter);

describe('RebaseCounter1799300000000', () => {
  it('gives an older automatic rebase the rebase counter and leaves a real CI return and a checks return as they were', async () => {
    const rebase = await seed('rebase-old', 'pipeline', 'merge conflict: automatic rebase');
    const ci = await seed('ci-return', 'pipeline', 'repo build', '{"ciOnly":false,"jobs":["build"]}');
    const noCheck = await seed('ci-no-check', 'pipeline', 'CI job deploy failed; no check covers it');
    const checks = await seed('checks-return', 'checks', 'merge conflict: automatic rebase');

    await migrate();

    expect(await counterOf(rebase)).toEqual([REBASE_COUNTER]);
    expect(await counterOf(ci)).toEqual(['pipeline']);
    expect(await counterOf(noCheck)).toEqual(['pipeline']);
    expect(await counterOf(checks)).toEqual(['checks']);
  });

  it('changes nothing more when it runs twice', async () => {
    const rebase = await seed('rebase-twice', 'pipeline', 'merge conflict: automatic rebase');
    await migrate();
    await migrate();
    expect(await counterOf(rebase)).toEqual([REBASE_COUNTER]);
  });
});
