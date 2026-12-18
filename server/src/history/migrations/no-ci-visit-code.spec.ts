import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { NoCiVisitCode1798300000000 } from './1798300000000-no-ci-visit-code';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-no-ci-code-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(NoCiVisitCode1798300000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

interface Visit {
  step?: string;
  code?: string | null;
}

let counter = 0;

async function migrate(): Promise<void> {
  const runner = old.createQueryRunner();
  try {
    await new NoCiVisitCode1798300000000().up(runner);
  } finally {
    await runner.release();
  }
}

/** Seeds a run with its visits in order and its pipeline logs oldest first; returns the visits' codes in order. */
async function seed(visits: Visit[], logs: string[]) {
  counter += 1;
  const runId = counter;
  await insert(old, 'runs', { id: runId, key: `no-ci-${runId}`, status: 'done', current_step: 'pipeline' });
  const dataSource = old;
  for (const visit of visits) {
    await insert(dataSource, 'step_stats', {
      run_id: runId,
      step: visit.step ?? 'pipeline',
      reason_code: visit.code ?? null,
    });
  }
  const [stat] = await dataSource.query<{ id: number }[]>(`SELECT id FROM step_stats WHERE run_id = ? LIMIT 1`, [
    runId,
  ]);
  for (const body of logs) {
    await insert(dataSource, 'documents', {
      run_id: runId,
      step_stat_id: stat?.id ?? 0,
      kind: 'pipeline_log',
      body,
    });
  }
  return runId;
}

const codesOf = async (runId: number) =>
  (
    await old.query<{ reason_code: string | null }[]>(
      'SELECT reason_code FROM step_stats WHERE run_id = ? ORDER BY id',
      [runId],
    )
  ).map((stat) => stat.reason_code);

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
