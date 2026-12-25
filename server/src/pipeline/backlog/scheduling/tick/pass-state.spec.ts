import { DataSource } from 'typeorm';
import { backgroundWork } from '../../../../core/runtime/background-work';
import { meterDatabase } from '../../../../api/database-meter.spec-helpers';
import { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import { NOW, seedBacklog, startRun, task } from '../../../../history/backlog/backlog.repository.spec-helpers';
import { DocumentRepository } from '../../../../history/documents/document.repository';
import { RunEntity } from '../../../../history/entities';
import { repositoryDatabase } from '../../../../history/repository.spec-helpers';
import { measureStatements } from '../../../../testing/query-count.spec-helpers';
import { RunRepository } from '../../../../history/runs/run.repository';
import { PassState } from './pass-state';

/** Two backlogs: one with tasks that depend on each other, a started epic with nested parts and a merge request; one with a started task. */
async function twoBacklogs() {
  const db = await repositoryDatabase();
  const backlogs = db.app.get(BacklogRepository);
  const documents = db.app.get(DocumentRepository);
  const repositories = { backlogs, documents };
  const shop = (await seedBacklog(backlogs, 'shop')).id as number;
  const blog = (await seedBacklog(backlogs, 'blog')).id as number;
  for (const [id, number] of [
    [shop, 1],
    [shop, 2],
    [blog, 1],
  ]) {
    await backlogs.saveMilestone({
      backlogId: id,
      number,
      title: `T${number}`,
      goal: '',
      status: 'active',
      createdAt: NOW,
    });
  }
  const own = { depends: [] as string[], covers: [] as string[], merged: {}, status: 'waiting' as const };
  await backlogs.saveTask(task(shop, 'shop-a', { ...own, position: 1 }));
  await backlogs.saveTask(task(shop, 'shop-b', { ...own, depends: ['shop-a'], chained: ['shop-a'], position: 2 }));
  await backlogs.saveTask(task(shop, 'shop-done', { ...own, status: 'merged', position: 3 }));
  await backlogs.saveTask(task(blog, 'blog-a', { ...own, position: 1 }));
  await startRun(db, 'shop-a-1');
  await startRun(db, 'blog-a-1');
  const runs = db.app.get(RunRepository);
  const epic = (await runs.findRun('shop-a-1')) as RunEntity;
  const manager = db.app.get(DataSource).manager;
  const copy = (key: string, parentRunId: number): Promise<RunEntity> =>
    manager.save(RunEntity, { ...epic, id: undefined, key, backlogId: null, taskId: null, parentRunId });
  const part = await copy('part-1', epic.id);
  await documents.putDocument(epic, 'merge_request', 'epic request');
  await documents.putDocument(part, 'subtasks', 'part subtasks');
  await documents.putDocument(epic, 'merge_request', 'newer epic request');
  await documents.putDocument(epic, 'brief', 'a kind the pass does not look at');
  // The wait log of the saved runs reads in the background: it ends before a spec counts.
  await backgroundWork.settled();
  return { db, backlogs, repositories, shop, blog, epic, part, meter: meterDatabase(manager.connection) };
}

describe('PassState', () => {
  it('reads two backlogs in one statement for each kind of fact, and holds what each task, run and part shows', async () => {
    const { db, backlogs, repositories, shop, blog, epic, part, meter } = await twoBacklogs();
    try {
      const { result: state, statements } = await meter.measure(() => PassState.read(repositories));

      // The backlogs, the tasks and their dependencies (two), the runs with their parts, the milestones and the latest documents.
      expect(statements).toBe(6);
      expect(state.backlogs().map((backlog) => backlog.id)).toEqual([shop, blog]);
      expect(state.tasksOf(shop)).toEqual(await backlogs.tasks(shop));
      expect(state.tasksOf(blog)).toEqual(await backlogs.tasks(blog));
      expect(state.tasksOf(shop)[1]).toMatchObject({ slug: 'shop-b', depends: ['shop-a'], chained: ['shop-a'] });
      expect(state.milestonesOf(shop)).toEqual(await backlogs.milestones(shop));
      expect(state.runsOf(shop).runOf('shop-a-1')?.id).toBe(epic.id);
      expect(state.runsOf(shop).runOf('blog-a-1')).toBeUndefined();
      expect(state.runsOf(blog).runOf('blog-a-1')).toBeDefined();
      expect(
        state
          .runsOf(shop)
          .partsOf(epic)
          .map((run) => run.key),
      ).toEqual([part.key]);
      expect(state.bodyOf('shop-a-1', 'merge_request')).toBe('newer epic request');
      expect(state.bodyOf('part-1', 'subtasks')).toBe('part subtasks');
      expect(state.bodyOf('shop-a-1', 'brief')).toBeNull();
      expect(state.bodyOf('blog-a-1', 'merge_request')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('reads nothing again when no backlog changed, and only the changed backlog when one did', async () => {
    const { db, backlogs, repositories, shop, blog, meter } = await twoBacklogs();
    try {
      const state = await PassState.read(repositories);

      const unchanged = await meter.measure(() => state.reread(repositories));
      expect(unchanged.statements).toBe(0);
      expect(unchanged.result).toBe(state);

      const [saved] = state.tasksOf(blog);
      state.saved({ ...saved, note: 'a note saved in the pass' });
      state.changed(blog);
      expect(state.tasksOf(blog)[0].note).toBe('a note saved in the pass');
      await backlogs.saveTask({ ...(await backlogs.tasks(blog))[0], note: 'a note saved in the pass' });
      await backlogs.saveTask({ ...(await backlogs.tasks(shop))[0], note: 'not read again' });
      await backgroundWork.settled();
      const first = await meter.measure(() => state.reread(repositories));

      // The backlogs, tasks (two), runs with their parts and milestones of the changed backlog; the documents are kept.
      expect(first.statements).toBe(5);
      expect(first.result.backlogs().map((backlog) => backlog.id)).toEqual([shop, blog]);
      expect(first.result.tasksOf(blog)[0].note).toBe('a note saved in the pass');
      expect(first.result.tasksOf(shop)).toEqual(state.tasksOf(shop));
      expect(first.result.bodyOf('shop-a-1', 'merge_request')).toBe('newer epic request');
    } finally {
      await db.close();
    }
  });

  it('never repeats a statement of its first read, with the same values, in the read of the changed backlogs', async () => {
    const { db, repositories, blog } = await twoBacklogs();
    try {
      const data = db.app.get(DataSource);
      const sent = (counted: { text: string; values: unknown[] }[]) =>
        counted.map(({ text, values }) => JSON.stringify([text, values]));
      const first = await measureStatements(data, () => PassState.read(repositories));
      first.result.changed(blog);

      const again = await measureStatements(data, () => first.result.reread(repositories));

      expect(sent(again.counted).filter((statement) => sent(first.counted).includes(statement))).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the tasks, backlogs and milestones of a state with no run to look at in fewer statements', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const repositories = { backlogs, documents: db.app.get(DocumentRepository) };
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'only', { depends: [], covers: [], merged: {}, status: 'waiting' }));
      await backgroundWork.settled();
      const meter = meterDatabase(db.app.get(DataSource));

      const read = await meter.measure(() => PassState.read(repositories));

      // The backlogs, the tasks and their dependencies (two) and the milestones: no run, part or document is read.
      expect(read.statements).toBe(4);
      expect(read.result.tasksOf(id).map((found) => found.slug)).toEqual(['only']);
    } finally {
      await db.close();
    }
  });
  it('reads no task of an accepted milestone but the ones an open task depends on, and the closed tasks of the others', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const repositories = { backlogs, documents: db.app.get(DocumentRepository) };
      const id = (await seedBacklog(backlogs)).id as number;
      const milestone = async (number: number, status: 'accepted' | 'active') =>
        (await backlogs.saveMilestone({ backlogId: id, number, title: `T${number}`, goal: '', status, createdAt: NOW }))
          .id;
      const old = (await milestone(1, 'accepted')) as number;
      const current = (await milestone(2, 'active')) as number;
      const own = { covers: [] as string[], merged: {} };
      await backlogs.saveTask(
        task(id, 'old-1', { ...own, depends: [], status: 'merged', milestoneId: old, position: 1 }),
      );
      await backlogs.saveTask(
        task(id, 'old-2', { ...own, depends: [], status: 'merged', milestoneId: old, position: 2 }),
      );
      await backlogs.saveTask(
        task(id, 'new-1', { ...own, depends: [], status: 'merged', milestoneId: current, position: 3 }),
      );
      await backlogs.saveTask(
        task(id, 'new-2', { ...own, depends: ['old-1'], status: 'waiting', milestoneId: current, position: 4 }),
      );
      await backgroundWork.settled();

      const state = await PassState.read(repositories);

      expect(state.tasksOf(id).map((found) => found.slug)).toEqual(['old-1', 'new-1', 'new-2']);
      expect(state.tasksOf(id)[2].depends).toEqual(['old-1']);
    } finally {
      await db.close();
    }
  });
});
