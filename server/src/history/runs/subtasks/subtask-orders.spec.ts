import { DataSource } from 'typeorm';
import { meterDatabase } from '../../../api/database-meter.spec-helpers';
import { LiveHub } from '../../../live/live.hub';
import { DocumentRepository } from '../../documents/document.repository';
import { repositoryDatabase, repositoryVisit } from '../../repository.spec-helpers';
import { VisitRepository } from '../../visits/visit.repository';
import { RunRepository } from '../run.repository';
import { SubtaskOrders } from './subtask-orders';

const plan = (ids: string[]) =>
  JSON.stringify(ids.map((id) => ({ id, title: id, description: '', files: [], proof: '' })));

/** The latest-document lookup of one `latestDocuments` call: one id lookup, then the rows by those ids. */
const isDocumentRead = (sql: string) => /MAX\("document"."id"\)/.test(sql);

async function epicWith(db: Awaited<ReturnType<typeof repositoryDatabase>>, key: string, order: string[]) {
  const runs = db.app.get(RunRepository);
  const epic = await runs.openWaiting(key, '/target');
  await db.app.get(DocumentRepository).putDocument(epic, 'subtasks', plan(order));
  for (const id of ['a', 'b']) await runs.openSubtask(`${key}-${id}`, epic.id, id);
  return epic;
}

const keysOf = (lines: { key: string }[] | undefined) => lines?.map((line) => line.key);

describe('SubtaskOrders', () => {
  it('reads no document on a second read, nor after a step change of a subtask', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const epic = await epicWith(db, 'e-1', ['b', 'a']);
      await runs.children([epic.id]);
      const second = await meter.measure(() => runs.children([epic.id]));
      expect(second.sources.filter(isDocumentRead)).toEqual([]);
      db.app.get(LiveHub).changed({ kind: 'visit', key: 'e-1-a', step: 'implement' });
      const third = await meter.measure(() => runs.children([epic.id]));
      expect(third.sources.filter(isDocumentRead)).toEqual([]);
      expect(keysOf(third.result.get(epic.id))).toEqual(['e-1-b', 'e-1-a']);
    } finally {
      await db.close();
    }
  });

  it('reads a new subtasks document once, right after it is written', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const epic = await epicWith(db, 'e-1', ['b', 'a']);
      await runs.children([epic.id]);
      await db.app.get(DocumentRepository).putDocument(epic, 'subtasks', plan(['a', 'b']));
      const after = await meter.measure(() => runs.children([epic.id]));
      expect(after.sources.filter(isDocumentRead)).toHaveLength(1);
      expect(keysOf(after.result.get(epic.id))).toEqual(['e-1-a', 'e-1-b']);
      const next = await meter.measure(() => runs.children([epic.id]));
      expect(next.sources.filter(isDocumentRead)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads a subtasks document a step stored as its visit output once, right after the visit', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const epic = await epicWith(db, 'e-1', ['b', 'a']);
      await runs.children([epic.id]);
      const draft = repositoryVisit();
      const document = { kind: 'subtasks', fileName: 'subtasks.json', body: plan(['a', 'b']) };
      await db.app.get(VisitRepository).finishVisit(epic, { ...draft, step: 'plan', document });
      const after = await meter.measure(() => runs.children([epic.id]));
      expect(after.sources.filter(isDocumentRead)).toHaveLength(1);
      expect(keysOf(after.result.get(epic.id))).toEqual(['e-1-a', 'e-1-b']);
    } finally {
      await db.close();
    }
  });

  it('reads only the epics it does not hold, in one statement, with the order an uncached read gives', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const orders = db.app.get(SubtaskOrders);
      const meter = meterDatabase(db.app.get(DataSource));
      const first = await epicWith(db, 'e-1', ['b', 'a']);
      const second = await epicWith(db, 'e-2', ['a', 'b']);
      await runs.children([first.id]);
      const read = await meter.measure(() => runs.children([first.id, second.id]));
      expect(read.sources.filter(isDocumentRead)).toHaveLength(1);
      expect(keysOf(read.result.get(first.id))).toEqual(['e-1-b', 'e-1-a']);
      expect(keysOf(read.result.get(second.id))).toEqual(['e-2-a', 'e-2-b']);
      const documents = await db.app.get(DocumentRepository).latestDocuments([first.id, second.id], ['subtasks']);
      expect(documents).toHaveLength(2);
      expect([...(await orders.orderOf([first.id, second.id]))]).toEqual([
        [first.id, ['b', 'a']],
        [second.id, ['a', 'b']],
      ]);
    } finally {
      await db.close();
    }
  });

  it('stops following the hub when the module is destroyed', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const epic = await epicWith(db, 'e-1', ['b', 'a']);
      await runs.children([epic.id]);
      await db.app.get(SubtaskOrders).onModuleDestroy();
      await db.app.get(DocumentRepository).putDocument(epic, 'subtasks', plan(['a', 'b']));
      const read = await meter.measure(() => runs.children([epic.id]));
      expect(read.sources.filter(isDocumentRead)).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
