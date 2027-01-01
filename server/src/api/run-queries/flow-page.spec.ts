import 'reflect-metadata';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { DataSource } from 'typeorm';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { flowPartOf } from '../../contract/views/live-parts';
import { DocumentRepository } from '../../history/documents/document.repository';
import { AttachmentStore } from '../../history/files/attachment-store';
import { imagesDir } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { save, visit } from '../../testing/runs.spec-helpers';
import { RunFiles } from '../files/run-files';
import { runName } from '../run-view/flow/flow';
import { viewTitle } from '../run-view/run-title';
import { meterDatabase } from '../database-meter.spec-helpers';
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

  it('leaves the pictures an ask of the plan chat showed out of its images, and keeps every other file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-asked-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-5', 'plan', 'waiting');
      const folder = imagesDir(app.get(AppConfig), 'proj-5');
      const names = [
        'plan/1/drawing-home-1440x900-light.png',
        'plan/1/drawing-about-1440x900-light.png',
        'plan/baseline/home-1440x900-light.png',
        'implement/1/home-1440x900-light.png',
        'checks/1/home-1440x900-light.png',
      ];
      for (const name of names) {
        await mkdir(join(folder, name, '..'), { recursive: true });
        await writeFile(join(folder, name), 'x');
      }
      const store = app.get(AttachmentStore);
      await store.claim('proj-5', [(await store.stage('note.png', Buffer.from('x'))).id]);
      const route = (name: string) => `/files/proj-5/images/${name}`;
      const ask = (key: string, kind: string, name: string) => ({
        key,
        role: 'planner',
        text: 'Is this right?',
        at: '2027-01-01T00:00:00.000Z',
        state: 'pending',
        kind,
        from: 'plan',
        attachments: [{ id: name, name, size: 1, path: route(name) }],
      });
      const queries = app.get(RunQueriesService);
      const meter = meterDatabase(app.get(DataSource));
      await queries.flow('proj-5');
      const without = await meter.measure(() => queries.flow('proj-5'));
      await app.get(DocumentRepository).putDocument(
        run,
        'plan_chat',
        JSON.stringify({
          entries: [ask('q1', 'question', names[0]), ask('escalate-q2', 'escalation', names[2])],
          revisions: [],
        }),
      );
      const asked = await meter.measure(() => queries.flow('proj-5'));

      expect(asked.result.files?.images.map(({ path }) => path).sort()).toEqual(
        [names[1], names[3], names[4]].map(route).concat('/files/proj-5/attachments/note.png').sort(),
      );
      expect(asked.result.files?.attachments.map(({ name }) => name)).toEqual(['note.png']);
      expect(without.result.files?.images).toHaveLength(6);
      expect((await app.get(RunFiles).view('proj-5')).images).toHaveLength(6);
      expect(asked.statements).toBe(without.statements);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads the run by its key once for a page, its files and links included', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-reads-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-3', 'implement', 'running');
      const queries = app.get(RunQueriesService);
      await queries.flow('proj-3');

      const read = await meterDatabase(app.get(DataSource)).measure(() => queries.flow('proj-3'));

      expect(read.sources.filter((source) => /FROM "runs".*"key" = \$1/.test(source))).toHaveLength(1);
      expect(read.result.files).toEqual(await app.get(RunFiles).view('proj-3'));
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

  it('reads the same number of statements for a run with 20 attempts as for one with 2, when no reviewer has a visit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-attempts-'));
    const app = await seededBoot(root);
    try {
      const data = app.get(DataSource);
      const visits = app.get(VisitRepository);
      /** A run in merge-request whose code-review visits each belong to an attempt of their own. */
      const withAttempts = async (key: string, count: number): Promise<void> => {
        const run = await save(app.get(RunRepository), key, 'merge-request', 'running');
        for (let index = 1; index <= count; index += 1) {
          const stat = await visits.finishVisit(run, visit('code-review', 'done'));
          await data.query(`UPDATE step_stats SET attempt_id = $1 WHERE id = $2`, [`${key}-attempt-${index}`, stat.id]);
        }
      };
      await withAttempts('proj-few', 2);
      await withAttempts('proj-many', 20);
      const queries = app.get(RunQueriesService);
      // Read each page once first, so both are measured under the same conditions.
      await queries.flow('proj-few');
      await queries.flow('proj-many');

      const few = await meterDatabase(data).measure(() => queries.flow('proj-few'));
      const many = await meterDatabase(data).measure(() => queries.flow('proj-many'));

      expect(many.sources.length).toBe(few.sources.length);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads the subtasks of an epic page without their briefs, and still totals the epic over them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-parts-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const epic = await runs.openWaiting('proj-epic', '/target');
      const part = await runs.openSubtask('proj-epic-a', epic.id, 'a');
      const prompt = `Part brief\n${'More about the part. '.repeat(100)}\nTAIL-MARKER`;
      await app.get(DataSource).query(`UPDATE runs SET prompt = $1 WHERE id = $2`, [prompt, part.id]);

      const read = await meterDatabase(app.get(DataSource)).measure(() => app.get(RunQueriesService).flow('proj-epic'));

      expect(read.result.epic).toBeDefined();
      expect(read.strings.filter((text) => text.includes('TAIL-MARKER'))).toEqual([]);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('names and titles a run as its whole prompt would, without reading the prompt past its brief head', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-name-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-long', 'implement', 'running');
      const prompt = `Rename the export button\n${'More about the change. '.repeat(100)}\nTAIL-MARKER`;
      await app.get(DataSource).query(`UPDATE runs SET prompt = $1 WHERE key = 'proj-long'`, [prompt]);
      const queries = app.get(RunQueriesService);

      const read = await meterDatabase(app.get(DataSource)).measure(() => queries.flow('proj-long'));

      expect(read.result.name).toBe(runName('proj-long', prompt));
      expect(read.result.title).toBe(viewTitle({ key: 'proj-long', briefHead: prompt }, null));
      expect(read.result.name).toBe('Rename the export button');
      expect(read.strings.filter((text) => text.includes('TAIL-MARKER'))).toEqual([]);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads a stopped run whose Replay waits for its step as working, with the sentence and only Stop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-flow-page-'));
    const app = await seededBoot(root, {
      startDetached: jest.fn(),
      leaving: () => ({ command: 'replay', step: 'implement' }),
    });
    try {
      await save(app.get(RunRepository), 'proj-1', 'implement', 'stopped');
      const page = await app.get(RunQueriesService).flow('proj-1');

      expect(page.state).toBe('working');
      expect(page.sentence).toBe('Replay waits for the running implement step to end.');
      expect(page.actions).toEqual(['stop']);
      expect(page.resume).toBe('running');
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
