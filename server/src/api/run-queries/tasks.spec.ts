import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../database-meter.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunQueriesService } from './run-queries.service';
import { Clock } from '../../core/clock';
import { PhaseTimes } from '../../core/output/phase-times';
import { RunListRows } from './run-list/rows';
import { PLAN_NOTE, SEQUENCE_STEPS, seedTaskSequence } from './task-sequence.spec-helpers';
import { sectionOf, taskSectionFromRows, TASK_SECTION_KEYS } from './tasks';

describe('RunQueriesService.tasks', () => {
  it('gives the task section of the run page of an epic with running tasks', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-tasks-part-')));
    try {
      const runs = app.get(RunRepository);
      const parent = await runs.begin('proj-t1', 'implement');
      await storeRun(runs, parent);
      await seedCall(app.get(AgentCallRepository), { runKey: parent.key, usd: 2 });
      await app
        .get(DocumentRepository)
        .putDocument(
          parent,
          'requirements',
          JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
        );
      const task = (id: string) => ({
        id,
        title: id,
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'running',
      });
      await app.get(DocumentRepository).putDocument(parent, 'subtasks', JSON.stringify([task('a'), task('b')]));
      await app.get(DocumentRepository).putDocument(parent, 'contract', 'decisions:\n- subtask a: store UTC\n');
      for (const id of ['a', 'b']) {
        const child = await runs.openSubtask(`proj-t1-${id}`, parent.id, id);
        writeRunState(child, { status: 'running', currentStep: 'implement' });
        await storeRun(runs, child);
        await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 1 });
      }

      const queries = app.get(RunQueriesService);
      const flow = await queries.flow('proj-t1');
      const { section } = await queries.tasks('proj-t1');

      expect(flow.tasks).toHaveLength(2);
      expect(flow.epic).toBeDefined();
      for (const name of TASK_SECTION_KEYS) {
        expect(section[name]).toEqual(flow[name]);
      }
      expect(Object.keys(section).every((name) => (TASK_SECTION_KEYS as readonly string[]).includes(name))).toBe(true);
    } finally {
      now.mockRestore();
      await app.close();
    }
  });

  it('reads the latest documents of the kinds it shows, not every document of the run', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-tasks-meter-')));
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-t2', 'implement');
      await storeRun(runs, parent);
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = { id: 'a', title: 'a', description: '', depends: [], files: [], proof: '', status: 'running' };
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task]));
      await documents.putDocument(parent, 'contract', 'decisions:\n- subtask a: store UTC\n');
      for (const n of [1, 2, 3]) {
        await documents.putDocument(parent, 'implement_log', `other document ${n}`);
      }
      const child = await runs.openSubtask('proj-t2-a', parent.id, 'a');
      writeRunState(child, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, child);
      await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 1 });

      const queries = app.get(RunQueriesService);
      const measured = await meterDatabase(app.get(DataSource)).measure(
        async () => (await queries.tasks('proj-t2')).section,
      );

      expect(measured.result.tasks).toHaveLength(1);
      expect(measured.result.tasks?.[0]?.run?.usd).toBe(1);
      expect(measured.strings.filter((text) => text.startsWith('other document'))).toEqual([]);
      expect(measured.sources.join(' ')).not.toContain('agent_exchanges');
    } finally {
      await app.close();
    }
  });

  it('lays a subtask line from its list row so that the section equals the one a whole build gives', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-tasks-rows-')));
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-t3', 'implement');
      await storeRun(runs, parent);
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string, depends: string[]) => ({
        id,
        title: id,
        description: '',
        depends,
        files: [],
        proof: '',
        status: 'running',
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task('a', []), task('b', ['a'])]));
      const first = await runs.openSubtask('proj-t3-a', parent.id, 'a');
      writeRunState(first, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, first);
      await seedCall(app.get(AgentCallRepository), { runKey: first.key, usd: 1 });
      const second = await runs.openSubtask('proj-t3-b', parent.id, 'b');
      writeRunState(second, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, second);

      const queries = app.get(RunQueriesService);
      const list = app.get(RunListRows);
      await list.read();
      const { view: older, notes } = await queries.flowWithNotes('proj-t3');

      writeRunState(first, { status: 'running', currentStep: 'code-review' });
      await storeRun(runs, first);
      const change = { kind: 'run' as const, key: first.key, columns: ['currentStep'] };
      const { rows } = await list.update([change], new PhaseTimes(app.get(Clock)));
      const laid = taskSectionFromRows(older, notes, 'proj-t3', older.epic?.workedMs ?? 0, [change], rows, new Map());

      const { section: whole } = await queries.tasks('proj-t3');
      expect(laid?.tasks?.find((line) => line.id === 'a')?.run?.currentStep).toBe('code-review');
      for (const name of TASK_SECTION_KEYS) {
        expect(laid?.[name]).toEqual(whole[name]);
      }
      expect(sectionOf(older).tasks).not.toEqual(laid?.tasks);

      // The epic's row has no worked time, so the one the caller gives is laid over its epic, with a line moved or not.
      expect(older.epic).toBeDefined();
      const worked = taskSectionFromRows(older, notes, 'proj-t3', 2_100_000, [change], rows, new Map());
      expect(worked?.epic).toEqual({ ...whole.epic, workedMs: 2_100_000 });
      const steady = taskSectionFromRows(older, notes, 'proj-t3', 300_000, [], [], new Map());
      expect(steady?.epic).toEqual({ ...older.epic, workedMs: 300_000 });
    } finally {
      now.mockRestore();
      await app.close();
    }
  });

  it('lays the section from rows equal to a whole build at each step of a sequence that frees a task and replaces a wait note', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-tasks-sequence-')));
    try {
      const sequence = await seedTaskSequence(app, 'proj-t4');
      const queries = app.get(RunQueriesService);
      const list = app.get(RunListRows);
      await list.read();
      let { view: page, notes } = await queries.flowWithNotes('proj-t4');
      const shown: Array<[string | undefined, string[] | undefined]> = [];
      for (const step of SEQUENCE_STEPS) {
        const change = await sequence.move(step);
        const { rows } = await list.update([change], new PhaseTimes(app.get(Clock)));
        const laid = taskSectionFromRows(page, notes, 'proj-t4', page.epic?.workedMs ?? 0, [change], rows, new Map());
        const whole = await queries.flowWithNotes('proj-t4');
        for (const name of TASK_SECTION_KEYS) {
          expect(laid?.[name]).toEqual(whole.view[name]);
        }
        const line = laid?.tasks?.find((item) => item.id === 'b');
        shown.push([line?.note, line?.waitsFor]);
        page = { ...page, ...laid };
        notes = whole.notes;
      }
      expect(shown).toEqual([
        ['b waits for the code host', ['a']],
        ['b waits for the code host', []],
        ['b waits for the agent limit', undefined],
        [PLAN_NOTE, undefined],
      ]);
    } finally {
      now.mockRestore();
      await app.close();
    }
  });
});
