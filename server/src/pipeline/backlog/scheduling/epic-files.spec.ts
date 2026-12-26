import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { backlogHarness } from '../main/backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness();
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

/** The parts the run of an epic stored, each naming its files. */
async function splitInto(harness: Harness, key: string, parts: Record<string, string[]>): Promise<void> {
  const run = (await harness.runs.findRun(key)) as RunEntity;
  const body = JSON.stringify(
    Object.entries(parts).map(([id, files]) => ({ id, title: id, description: id, depends: [], files, proof: '' })),
  );
  await harness.db.app.get(DocumentRepository).putDocument(run, SUBTASKS_KIND, body);
}

async function backlogWithEpic(harness: Harness) {
  const backlog = await harness.seedBacklog('one', { owner: 'ada' });
  const milestone = await harness.seedMilestone(backlog.id as number, 1);
  const id = backlog.id as number;
  const milestoneId = milestone.id as number;
  await harness.seedTask(id, 'epic', { milestoneId, files: ['brief.md'], runKey: 'epic-1', status: 'running' });
  return { id, milestoneId };
}

describe('EpicFiles', () => {
  it('gives a started epic task the files its parts name, chains the task that names one, and then changes nothing', () =>
    withHarness(async (h) => {
      const { id, milestoneId } = await backlogWithEpic(h);
      await h.seedTask(id, 'other', { milestoneId, files: ['server/src/db/'] });
      await splitInto(h, 'epic-1', { one: ['server/src/db/run.ts'], two: ['brief.md', 'two.ts'] });
      const backlogs = await h.passState();

      await h.epicFiles.run(backlogs);

      expect((await h.task(id, 'epic')).files).toEqual(['brief.md', 'server/src/db/run.ts', 'two.ts']);
      expect((await h.task(id, 'other')).depends).toEqual(['epic']);
      expect((await h.backlogs.decisions(id)).map(({ text }) => text)).toEqual([
        'other depends on epic: both change server/src/db/run.ts',
      ]);
      expect((await h.task(id, 'epic')).revision).toBe(0);
      expect((await h.task(id, 'other')).revision).toBe(0);

      await h.epicFiles.run(backlogs);

      expect((await h.task(id, 'epic')).revision).toBe(0);
      expect(await h.backlogs.decisions(id)).toHaveLength(1);
    }));

  it('saves no task whose parts add no file, nor one that has not started', () =>
    withHarness(async (h) => {
      const { id, milestoneId } = await backlogWithEpic(h);
      await h.seedTask(id, 'planned', { milestoneId, files: ['p.ts'] });
      await splitInto(h, 'epic-1', { one: ['brief.md'] });

      await h.epicFiles.run(await h.passState());

      expect((await h.task(id, 'epic')).revision).toBe(0);
      expect((await h.task(id, 'planned')).revision).toBe(0);
    }));

  it('reads a part that names no files as naming none', () =>
    withHarness(async (h) => {
      const { id } = await backlogWithEpic(h);
      const run = (await h.runs.findRun('epic-1')) as RunEntity;
      await h.db.app.get(DocumentRepository).putDocument(run, SUBTASKS_KIND, '[{"id":"one","title":"one"}]');

      await h.epicFiles.run(await h.passState());

      expect((await h.task(id, 'epic')).files).toEqual(['brief.md']);
    }));

  it('keeps a merge OK that landed after the pass read the task', () =>
    withHarness(async (h) => {
      const { id } = await backlogWithEpic(h);
      await splitInto(h, 'epic-1', { one: ['one.ts'] });
      const state = await h.passState();
      await h.backlogs.saveTask({ ...(await h.task(id, 'epic')), mergeOk: true });

      await h.epicFiles.run(state);

      expect(await h.task(id, 'epic')).toMatchObject({ files: ['brief.md', 'one.ts'], mergeOk: true });
    }));

  it('reads no document of its own: the subtasks of a run come from the pass state', () =>
    withHarness(async (h) => {
      const { id } = await backlogWithEpic(h);
      await splitInto(h, 'epic-1', { one: ['one.ts'] });
      const state = await h.passState();
      const documents = h.db.app.get(DocumentRepository);
      const read = jest.spyOn(documents, 'latestBody');

      await h.epicFiles.run(state);

      expect(read).not.toHaveBeenCalled();
      expect((await h.task(id, 'epic')).files).toEqual(['brief.md', 'one.ts']);
    }));
});
