import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { seededBoot } from '../../../api/runs-boot.spec-helpers';
import { meterDatabase } from '../../../api/database-meter.spec-helpers';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { RunRepository } from '../run.repository';

async function withRuns(body: (runs: RunRepository, data: DataSource) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-listed-runs-')));
  try {
    await body(app.get(RunRepository), app.get(DataSource));
  } finally {
    await app.close();
  }
}

describe('listedRuns', () => {
  it('selects no prompt column and cuts the brief head at 1000 characters', () =>
    withRuns(async (runs, data) => {
      const run = await runs.openWaiting('long-1', '/target');
      run.prompt = 'y'.repeat(3000);
      await storeRun(runs, run);
      const short = await runs.openWaiting('short-1', '/target');
      short.prompt = 'a short brief';
      await storeRun(runs, short);
      const meter = meterDatabase(data);
      const read = await meter.measure(() => runs.listedRuns());
      expect(read.sources.some((source) => source.includes('AS "run_prompt"'))).toBe(false);
      const heads = new Map(read.result.map((row) => [row.key, row.briefHead]));
      expect(heads.get('long-1')).toBe('y'.repeat(1000));
      expect(heads.get('short-1')).toBe('a short brief');
      expect(read.result.every((row) => !('prompt' in row))).toBe(true);
    }));

  it('gives every other column and the order of listRuns, and filters the same', () =>
    withRuns(async (runs) => {
      await runs.openWaiting('one-1', '/target');
      await runs.openWaiting('two-1', '/target');
      await runs.openWaiting('three-1', '/target');
      const full = await runs.listRuns();
      const listed = await runs.listedRuns();
      expect(listed.map((row) => row.key)).toEqual(full.map((row) => row.key));
      for (const [at, row] of listed.entries()) {
        const { prompt: _prompt, ...rest } = full[at];
        expect(row).toEqual({ ...rest, briefHead: full[at].prompt });
      }
      const byKey = await runs.listedRuns({ key: full[1].key });
      expect(byKey.map((row) => row.key)).toEqual([full[1].key]);
    }));
});
