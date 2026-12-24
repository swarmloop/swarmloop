import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { DataSource } from 'typeorm';
import { tmpdir } from 'os';
import { join } from 'path';
import { flowPartOf } from '../../contract/views/live-parts';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { RunFiles } from '../files/run-files';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunQueriesService } from './run-queries.service';

describe('the run page files', () => {
  it('carries the files of RunFiles.view and sends them in a flow part only when they differ', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-1', 'implement', 'running');
      const queries = app.get(RunQueriesService);
      const page = await queries.flow('proj-1');
      expect(page.files).toEqual(await app.get(RunFiles).view('proj-1'));

      const same = await queries.flow('proj-1');
      expect(flowPartOf(page, same)).toBeNull();

      const changed = { ...page, files: { ...page.files, attachments: [{ id: 'a', name: 'a.txt', size: 1 }] } };
      const part = flowPartOf(page, changed);
      expect(part).toMatchObject({ key: 'proj-1', changed: { files: changed.files } });
      expect(Object.keys((part as { changed: object }).changed)).toEqual(['files']);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shows the run's kept active time with no visit row behind it", async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-time-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-2', 'implement', 'running');
      await app.get(DataSource).query(`UPDATE runs SET active_ms = 123456 WHERE key = 'proj-2'`);

      const page = await app.get(RunQueriesService).flow('proj-2');

      expect(page.metrics.durationMs).toBe(123456);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
