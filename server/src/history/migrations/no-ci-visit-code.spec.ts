import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { VisitRepository } from '../visits/visit.repository';
import { NoCiVisitCode1798300000000 } from './1798300000000-no-ci-visit-code';
import { insert } from './migration-insert.spec-helpers';

type App = Awaited<ReturnType<typeof boot>>;

// One app serves every case: each case seeds a run of its own and reads only that run after the migration.
let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-no-ci-code-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

interface Visit {
  step?: string;
  code?: string | null;
}

let counter = 0;

async function migrate(): Promise<void> {
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await new NoCiVisitCode1798300000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** Seeds a run with its visits in order and its pipeline logs oldest first; returns the visits' codes in order. */
async function seed(visits: Visit[], logs: string[]) {
  const key = `no-ci-${(counter += 1)}`;
  const run = await save(app.get(RunRepository), key, 'pipeline', 'done');
  const dataSource = app.get(DataSource);
  for (const visit of visits) {
    await insert(dataSource, 'step_stats', {
      run_id: run.id,
      step: visit.step ?? 'pipeline',
      reason_code: visit.code ?? null,
    });
  }
  const [stat] = await dataSource.query<{ id: number }[]>(`SELECT id FROM step_stats WHERE run_id = ? LIMIT 1`, [
    run.id,
  ]);
  for (const body of logs) {
    await insert(dataSource, 'documents', {
      run_id: run.id,
      step_stat_id: stat?.id ?? 0,
      kind: 'pipeline_log',
      body,
    });
  }
  return run.id;
}

const codesOf = async (runId: number) =>
  (await app.get(VisitRepository).listStats(runId)).map((stat) => stat.reasonCode);

describe('NoCiVisitCode1798300000000', () => {
  it.each(['result: none', 'result: none\nno pipeline', '\n  CI skipped: no CI on this project'])(
    'gives the last pipeline visit NO_CI when the log is %j',
    async (log) => {
      const runId = await seed([{}], [log]);
      await migrate();
      expect(await codesOf(runId)).toEqual(['NO_CI']);
    },
  );

  it('gives no code to a visit whose log has a result line', async () => {
    const runId = await seed([{}], ['result: passed']);
    await migrate();
    expect(await codesOf(runId)).toEqual([null]);
  });

  it('keeps a code the visit already has', async () => {
    const runId = await seed([{ code: 'OTHER' }], ['result: none']);
    await migrate();
    expect(await codesOf(runId)).toEqual(['OTHER']);
  });

  it('codes only the last pipeline visit', async () => {
    const runId = await seed([{}, { step: 'implement' }, {}, { step: 'code-review' }], ['result: none']);
    await migrate();
    expect(await codesOf(runId)).toEqual([null, null, 'NO_CI', null]);
  });

  it('lets the latest log decide', async () => {
    const withSign = await seed([{}], ['result: none', 'result: passed']);
    const withoutSign = await seed([{}], ['result: passed', 'result: none']);
    await migrate();
    expect(await codesOf(withSign)).toEqual([null]);
    expect(await codesOf(withoutSign)).toEqual(['NO_CI']);
  });

  it('changes a run with no pipeline visit or no pipeline log in no way', async () => {
    const noVisit = await seed([{ step: 'implement' }], ['result: none']);
    const noLog = await seed([{}], []);
    await migrate();
    expect(await codesOf(noVisit)).toEqual([null]);
    expect(await codesOf(noLog)).toEqual([null]);
  });

  it('changes nothing more when it runs twice', async () => {
    const runId = await seed([{}, {}], ['result: none']);
    await migrate();
    const once = await codesOf(runId);
    await migrate();
    expect(await codesOf(runId)).toEqual(once);
    expect(once).toEqual([null, 'NO_CI']);
  });
});
